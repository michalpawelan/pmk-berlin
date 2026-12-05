/**
 * PMK Berlin - Events Manager
 * Laedt Events aus Google Sheets (kostenlos, kein API-Key noetig)
 */

const EventsManager = (function() {
  'use strict';

  // ============================================
  // Konfiguration - HIER ANPASSEN
  // ============================================
  const CONFIG = {
    // Events API (proxied through Netlify Function)
    EVENTS_API: '/.netlify/functions/events-proxy',

    // Fallback auf lokale JSON wenn Google Sheets nicht erreichbar
    FALLBACK_JSON: '/events.json',

    // Cache-Dauer in Minuten
    CACHE_DURATION: 5
  };

  // SPALTEN (8 Spalten - alles auf Polnisch):
  // A: Tytul    B: Data    C: Godzina    D: Opis    E: Zdjecie (URL)    F: Miejsce    G: Adres    H: Opublikowane (TAK/NIE)

  let eventsCache = null;
  let cacheTimestamp = null;

  // ============================================
  // Google Sheets laden
  // ============================================
  async function fetchFromGoogleSheets() {
    const url = CONFIG.EVENTS_API;

    try {
      const response = await fetch(url);
      const text = await response.text();

      const jsonString = text.match(/google\.visualization\.Query\.setResponse\(([\s\S]*)\);?/);
      if (!jsonString || !jsonString[1]) {
        throw new Error('Ungueltiges Google Sheets Format');
      }

      const data = JSON.parse(jsonString[1]);
      return parseGoogleSheetsData(data);
    } catch (error) {
      // Google Sheets nicht erreichbar, lade Fallback
      return fetchFromFallback();
    }
  }

  function parseGoogleSheetsData(data) {
    const rows = data.table.rows;
    const events = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row.c || !row.c[0]) continue;

      const getValue = (index) => {
        const cell = row.c[index];
        return cell ? (cell.v || cell.f || '') : '';
      };

      // Spalte H: Nur veroeffentlichte Events
      const published = getValue(7);
      if (published && String(published).toUpperCase() === 'NIE') continue;

      // Datum parsen (Spalte B)
      let dateStr = '';
      const dateCell = row.c && row.c[1];
      if (dateCell) {
        const rawVal = dateCell.v;
        const fmtVal = dateCell.f;
        const dateMatch = String(rawVal || '').match(/Date\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*/);
        if (dateMatch) {
          dateStr = `${dateMatch[1]}-${String(parseInt(dateMatch[2])+1).padStart(2,'0')}-${String(dateMatch[3]).padStart(2,'0')}`;
        }
        if (!dateStr && fmtVal) {
          const iso = String(fmtVal).match(/(\d{4})-(\d{2})-(\d{2})/);
          if (iso) dateStr = fmtVal;
        }
        if (!dateStr && fmtVal) {
          const de = String(fmtVal).match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
          if (de) dateStr = `${de[3]}-${de[2].padStart(2,'0')}-${de[1].padStart(2,'0')}`;
        }
        if (!dateStr && rawVal) dateStr = String(rawVal);
      }

      // ID aus Titel generieren
      const title = getValue(0);
      const slug = title.toLowerCase()
        .replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, c => ({'ą':'a','ć':'c','ę':'e','ł':'l','ń':'n','ó':'o','ś':'s','ź':'z','ż':'z','Ą':'a','Ć':'c','Ę':'e','Ł':'l','Ń':'n','Ó':'o','Ś':'s','Ź':'z','Ż':'z'}[c] || c))
        .replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');

      // Zeit parsen (Spalte C) - Google Sheets gibt Date(1899,11,30,HH,MM,SS) zurueck
      // Unterstuetzt auch Zeitbereiche wie "10:00-20:00" oder "10:00 - 20:00"
      let timeStr = '';
      let endTimeStr = '';
      const timeCell = row.c && row.c[2];
      if (timeCell) {
        const rawTime = String(timeCell.v || '');
        const fmtTime = timeCell.f || '';
        // Zeitbereich als Text: "10:00-20:00" oder "10:00 - 20:00"
        const rangeMatch = (fmtTime || rawTime).match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
        if (rangeMatch) {
          timeStr = rangeMatch[1];
          endTimeStr = rangeMatch[2];
        } else {
          const timeMatch = rawTime.match(/Date\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*(\d+)\s*,\s*(\d+)/);
          if (timeMatch) {
            timeStr = `${String(timeMatch[1]).padStart(2,'0')}:${String(timeMatch[2]).padStart(2,'0')}`;
          } else if (fmtTime && fmtTime.match(/\d{1,2}:\d{2}/)) {
            timeStr = fmtTime;
          } else if (rawTime && rawTime.match(/\d{1,2}:\d{2}/)) {
            timeStr = rawTime;
          }
        }
      }

      const description = getValue(3);
      const location = getValue(5) || 'Johannes-Basilika';
      const address = getValue(6) || 'Lilienthalstraße 5, 12049 Berlin';

      events.push({
        id: slug || `event-${i}`,
        title: title,
        date: dateStr,
        time: timeStr,
        endTime: endTimeStr || undefined,
        shortDesc: description.length > 120 ? description.substring(0, 120) + '...' : description,
        fullDesc: description,
        imageUrl: convertGoogleDriveUrl(getValue(4)),
        location: location,
        address: address
      });
    }

    return uniquifyEventIds(events.filter(e => e.title && e.date));
  }

  // Mehrere Termine mit gleichem Titel (z. B. Rekolekcje an 3 Tagen, Katecheza
  // jeden Monat) ergaben dieselbe ID — die Detailseite zeigte dann immer den
  // ersten Treffer. Doppelte bekommen deshalb das Datum angehängt; `slug`
  // bleibt der reine Titel-Slug, damit alte Links weiter aufgelöst werden.
  function uniquifyEventIds(events) {
    const count = {};
    events.forEach(e => { e.slug = e.id; count[e.id] = (count[e.id] || 0) + 1; });
    const seen = {};
    events.forEach(e => {
      if (count[e.slug] < 2) return;
      const datePart = String(e.date).toLowerCase().replace(/[^a-z0-9-]/g, '');
      let id = `${e.slug}-${datePart}`;
      if (seen[id]) id += `-${String(e.time || '').replace(/[^0-9]/g, '') || seen[id]}`;
      seen[id] = (seen[id] || 0) + 1;
      e.id = id;
    });
    return events;
  }

  async function fetchFromFallback() {
    try {
      const response = await fetch(CONFIG.FALLBACK_JSON);
      return await response.json();
    } catch (error) {
      // Fallback JSON auch nicht erreichbar
      return [];
    }
  }

  // Google Drive Links in direkte Bild-URLs umwandeln
  function convertGoogleDriveUrl(url) {
    if (!url) return '';
    const driveMatch = url.match(/\/d\/([a-zA-Z0-9_-]+)/) ||
                       url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (driveMatch) {
      return `https://lh3.googleusercontent.com/d/${driveMatch[1]}=w800`;
    }
    return url;
  }

  // ============================================
  // Cache Management
  // ============================================
  async function getEvents(forceRefresh = false) {
    const now = Date.now();
    const cacheValid = cacheTimestamp &&
      (now - cacheTimestamp) < (CONFIG.CACHE_DURATION * 60 * 1000);

    if (!forceRefresh && cacheValid && eventsCache) {
      return eventsCache;
    }

    eventsCache = await fetchFromGoogleSheets();
    cacheTimestamp = now;
    return eventsCache;
  }

  // ============================================
  // Event Filtering & Sorting
  // ============================================
  async function getUpcomingEvents(limit = 10) {
    const events = await getEvents();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return events
      .filter(e => new Date(e.date) >= today)
      .sort((a, b) => new Date(a.date) - new Date(b.date))
      .slice(0, limit);
  }

  async function getFeaturedEvents() {
    const events = await getEvents();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return events
      .filter(e => e.featured && new Date(e.date) >= today)
      .sort((a, b) => new Date(a.date) - new Date(b.date));
  }

  async function getEventsByCategory(category) {
    const events = await getEvents();
    return events.filter(e =>
      (e.category || '').toLowerCase() === category.toLowerCase()
    );
  }

  // Löst eine ID aus der URL gegen eine Event-Liste auf. Eindeutiger Treffer
  // gewinnt; bei alten/mehrdeutigen Links (reiner Titel-Slug, veraltetes Datum,
  // alter Cache mit doppelten IDs) den nächsten kommenden Termin nehmen,
  // sonst den zuletzt vergangenen.
  function findEventById(events, id) {
    if (!Array.isArray(events) || !id) return undefined;
    const list = events.filter(e => e && e.id);
    const exact = list.filter(e => e.id === id);
    if (exact.length === 1) return exact[0];
    let candidates = exact;
    if (!candidates.length) {
      const base = id.replace(/-\d{4}-\d{2}-\d{2}(-\d+)?$/, '');
      candidates = list.filter(e => (e.slug || e.id) === base);
    }
    if (!candidates.length) return undefined;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const sorted = candidates.slice().sort((a, b) => new Date(a.date) - new Date(b.date));
    return sorted.find(e => new Date(e.date) >= today) || sorted[sorted.length - 1];
  }

  async function getEventById(id) {
    const events = await getEvents();
    return findEventById(events, id);
  }

  // ============================================
  // Kalender-Export
  // ============================================
  function generateICS(event) {
    const startDate = formatICSDate(event.date, event.time);
    const endDate = formatICSDate(event.date, event.time, 2);

    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//PMK Berlin//Events//PL',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `DTSTART:${startDate}`,
      `DTEND:${endDate}`,
      `SUMMARY:${escapeICS(event.title)}`,
      `DESCRIPTION:${escapeICS(event.shortDesc || event.fullDesc)}`,
      `LOCATION:${escapeICS((event.location || '') + ', ' + (event.address || ''))}`,
      `UID:${event.id}@pmk-berlin.de`,
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    return ics;
  }

  function formatICSDate(date, time, addHours = 0) {
    const d = new Date(date);
    if (time) {
      const [hours, minutes] = time.split(':');
      d.setHours(parseInt(hours) + addHours, parseInt(minutes), 0);
    }
    return d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  }

  function escapeICS(text) {
    if (!text) return '';
    return text
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\n/g, '\\n');
  }

  function downloadICS(event) {
    const ics = generateICS(event);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = `${event.id}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  function getGoogleCalendarUrl(event) {
    const startDate = formatGoogleDate(event.date, event.time);
    const endDate = formatGoogleDate(event.date, event.time, 2);

    const params = new URLSearchParams({
      action: 'TEMPLATE',
      text: event.title,
      dates: `${startDate}/${endDate}`,
      details: event.shortDesc || event.fullDesc || '',
      location: `${event.location || ''}, ${event.address || ''}`,
      ctz: 'Europe/Berlin'
    });

    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  function formatGoogleDate(date, time, addHours = 0) {
    const d = new Date(date);
    if (time) {
      const [hours, minutes] = time.split(':');
      d.setHours(parseInt(hours) + addHours, parseInt(minutes), 0);
    }
    return d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  }

  // ============================================
  // Google Maps
  // ============================================
  function getGoogleMapsEmbedUrl(address) {
    return `https://maps.google.com/maps?q=${encodeURIComponent(address)}&output=embed`;
  }

  function getGoogleMapsUrl(address) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
  }

  // ============================================
  // Datum Formatierung
  // ============================================
  // Sprache hängt nur an der URL: /de/* ist Deutsch, alles andere Polnisch
  function dateLang() {
    return window.location.pathname.indexOf('/de/') === 0 ? 'de' : 'pl';
  }

  function formatDate(dateStr, options = {}) {
    const date = new Date(dateStr);
    const defaultOptions = {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    };
    const locale = dateLang() === 'de' ? 'de-DE' : 'pl-PL';
    return date.toLocaleDateString(locale, { ...defaultOptions, ...options });
  }

  const MONTHS_SHORT = {
    pl: ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'],
    de: ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez']
  };
  const WEEKDAYS = {
    pl: ['Niedziela', 'Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota'],
    de: ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag']
  };

  function formatDateShort(dateStr) {
    const date = new Date(dateStr);
    const day = String(date.getDate()).padStart(2, '0');
    return { day, month: MONTHS_SHORT[dateLang()][date.getMonth()] };
  }

  function getWeekday(dateStr) {
    return WEEKDAYS[dateLang()][new Date(dateStr).getDay()];
  }

  // ============================================
  // Public API
  // ============================================
  return {
    setEventsApi: (url) => CONFIG.EVENTS_API = url,

    getEvents,
    getUpcomingEvents,
    getFeaturedEvents,
    getEventsByCategory,
    getEventById,
    findEventById,

    downloadICS,
    getGoogleCalendarUrl,

    getGoogleMapsUrl,
    getGoogleMapsEmbedUrl,

    formatDate,
    formatDateShort,
    getWeekday
  };
})();

window.EventsManager = EventsManager;
