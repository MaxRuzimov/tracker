(function (global) {
  var KEY = 'kunlikAmalData';
  var PRAYER_KEYS = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
  var DEFAULT_DEEDS = [
    { id: 'quran', uz: "Qur'on o'qish", en: 'Read Quran' },
    { id: 'dhikr', uz: 'Zikr', en: 'Dhikr' },
    { id: 'sadaqah', uz: 'Sadaqa', en: 'Charity' },
    { id: 'knowledge', uz: 'Ilm olish', en: 'Seek knowledge' },
  ];

  function defaultData() {
    return {
      settings: {
        lang: 'uz',
        calcMethod: 'MWL',
        asrFactor: 1,
        location: { lat: null, lon: null, auto: true },
        notificationsEnabled: false,
        customDeeds: [],
        lastWeeklyAlertWeek: null,
      },
      days: {},
    };
  }

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return defaultData();
      var parsed = JSON.parse(raw);
      var base = defaultData();
      return {
        settings: Object.assign(base.settings, parsed.settings || {}),
        days: parsed.days || {},
      };
    } catch (e) {
      return defaultData();
    }
  }

  function save(data) {
    localStorage.setItem(KEY, JSON.stringify(data));
  }

  function dateKey(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, '0');
    var d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function getDay(data, key) {
    if (!data.days[key]) {
      data.days[key] = { prayers: {}, deeds: {} };
    }
    return data.days[key];
  }

  function allDeeds(data) {
    return DEFAULT_DEEDS.concat(data.settings.customDeeds || []);
  }

  function isDayComplete(day) {
    if (!day) return false;
    return PRAYER_KEYS.every(function (k) { return !!day.prayers[k]; });
  }

  // streak = consecutive days ending today (or yesterday, if today isn't finished yet)
  // where all 5 prayers were completed
  function computeStreaks(data) {
    var today = new Date();
    var cursor = new Date(today);
    var current = 0;
    var todayKey = dateKey(today);
    var todayDay = data.days[todayKey];
    if (!isDayComplete(todayDay)) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (true) {
      var key = dateKey(cursor);
      if (isDayComplete(data.days[key])) {
        current++;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    }

    var best = 0;
    var run = 0;
    var keys = Object.keys(data.days).sort();
    var prevDate = null;
    keys.forEach(function (key) {
      if (!isDayComplete(data.days[key])) { run = 0; prevDate = null; return; }
      var d = new Date(key + 'T00:00:00');
      if (prevDate) {
        var diff = Math.round((d - prevDate) / 86400000);
        run = diff === 1 ? run + 1 : 1;
      } else {
        run = 1;
      }
      prevDate = d;
      if (run > best) best = run;
    });
    if (current > best) best = current;

    return { current: current, best: best };
  }

  // returns array of {date, key, pct} for every day in the given month
  function monthGrid(data, year, month) {
    var out = [];
    var daysInMonth = new Date(year, month + 1, 0).getDate();
    for (var d = 1; d <= daysInMonth; d++) {
      var date = new Date(year, month, d);
      var key = dateKey(date);
      var day = data.days[key];
      var total = PRAYER_KEYS.length;
      var done = day ? PRAYER_KEYS.filter(function (k) { return !!day.prayers[k]; }).length : 0;
      out.push({ date: date, key: key, pct: total ? done / total : 0, done: done, total: total });
    }
    return out;
  }

  // Monday of the calendar week containing `date`
  function weekStart(date) {
    var d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    var dow = d.getDay(); // 0=Sun..6=Sat
    var diff = dow === 0 ? -6 : 1 - dow;
    d.setDate(d.getDate() + diff);
    return d;
  }

  function summarizeRange(data, startDate, numDays) {
    var done = 0, trackedDays = 0;
    for (var i = 0; i < numDays; i++) {
      var d = new Date(startDate);
      d.setDate(d.getDate() + i);
      var day = data.days[dateKey(d)];
      if (day) {
        trackedDays++;
        done += PRAYER_KEYS.filter(function (k) { return !!day.prayers[k]; }).length;
      }
    }
    var total = PRAYER_KEYS.length * numDays;
    return { done: done, missed: total - done, total: total, trackedDays: trackedDays };
  }

  // summary for the Mon-Sun calendar week starting at `monday`
  function weekSummary(data, monday) {
    var summary = summarizeRange(data, monday, 7);
    var sunday = new Date(monday);
    sunday.setDate(sunday.getDate() + 6);
    summary.monday = monday;
    summary.sunday = sunday;
    return summary;
  }

  // rolling last-7-days summary ending today, for the native notification body
  function trailingWeekSummary(data) {
    var start = new Date();
    start.setDate(start.getDate() - 6);
    return summarizeRange(data, start, 7);
  }

  function monthStats(data, year, month) {
    var daysInMonth = new Date(year, month + 1, 0).getDate();
    var today = new Date();
    var done = 0, possible = 0, completeDays = 0, elapsedDays = 0;
    for (var d = 1; d <= daysInMonth; d++) {
      var date = new Date(year, month, d);
      if (date > today) break;
      elapsedDays++;
      possible += PRAYER_KEYS.length;
      var day = data.days[dateKey(date)];
      if (day) {
        var c = PRAYER_KEYS.filter(function (k) { return !!day.prayers[k]; }).length;
        done += c;
        if (c === PRAYER_KEYS.length) completeDays++;
      }
    }
    return {
      year: year, month: month, done: done, possible: possible,
      pct: possible ? done / possible : 0, completeDays: completeDays, elapsedDays: elapsedDays,
    };
  }

  // most recent `n` months (including current), newest first
  function recentMonths(data, n) {
    var out = [];
    var now = new Date();
    for (var i = 0; i < n; i++) {
      var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      out.push(monthStats(data, d.getFullYear(), d.getMonth()));
    }
    return out;
  }

  global.Store = {
    load: load,
    save: save,
    dateKey: dateKey,
    getDay: getDay,
    allDeeds: allDeeds,
    isDayComplete: isDayComplete,
    computeStreaks: computeStreaks,
    monthGrid: monthGrid,
    weekStart: weekStart,
    weekSummary: weekSummary,
    trailingWeekSummary: trailingWeekSummary,
    monthStats: monthStats,
    recentMonths: recentMonths,
    PRAYER_KEYS: PRAYER_KEYS,
    DEFAULT_DEEDS: DEFAULT_DEEDS,
  };
})(window);
