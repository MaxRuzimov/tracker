(function () {
  var state = Store.load();
  I18n.setLang(state.settings.lang);

  var currentTab = 'today';
  var historyMonth = new Date();
  var todayTimesCache = null; // {key, times}

  var els = {
    appTitle: document.getElementById('appTitle'),
    streakBadge: document.getElementById('streakBadge'),
    weeklyAlertBanner: document.getElementById('weeklyAlertBanner'),
    views: {
      today: document.getElementById('view-today'),
      history: document.getElementById('view-history'),
      settings: document.getElementById('view-settings'),
    },
    tabBtns: document.querySelectorAll('.tab-btn'),
  };

  var pendingWeeklyAlert = null; // {monday, sunday, done, missed, total}
  var locationError = false;

  function persist() { Store.save(state); }

  function t(key) { return I18n.t(key); }

  function fmtTime(date) {
    if (!date) return '--:--';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function hasLocation() {
    return state.settings.location.lat != null && state.settings.location.lon != null;
  }

  function getTodayTimes() {
    if (!hasLocation()) return null;
    var key = Store.dateKey(new Date());
    if (todayTimesCache && todayTimesCache.key === key &&
        todayTimesCache.method === state.settings.calcMethod &&
        todayTimesCache.asrFactor === state.settings.asrFactor) {
      return todayTimesCache.times;
    }
    var tzOffset = -new Date().getTimezoneOffset() / 60;
    var times = Adhan.computeTimes(
      new Date(), state.settings.location.lat, state.settings.location.lon,
      tzOffset, state.settings.calcMethod, state.settings.asrFactor
    );
    todayTimesCache = { key: key, method: state.settings.calcMethod, asrFactor: state.settings.asrFactor, times: times };
    return times;
  }

  // ---------- native bridge helpers ----------
  function isNative() {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  }

  function detectLocation() {
    return new Promise(function (resolve, reject) {
      if (isNative() && window.Capacitor.Plugins.Geolocation) {
        var Geo = window.Capacitor.Plugins.Geolocation;
        // getCurrentPosition() alone does not reliably trigger the Android
        // permission prompt; it must be requested explicitly first.
        Geo.requestPermissions()
          .then(function (status) {
            if (status.location === 'denied' || status.coarseLocation === 'denied') {
              throw new Error('location permission denied');
            }
            return Geo.getCurrentPosition();
          })
          .then(function (pos) {
            resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude });
          })
          .catch(function (err) {
            console.error('Geolocation failed:', err);
            reject(err);
          });
      } else if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(function (pos) {
          resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        }, function (err) {
          console.error('Geolocation failed:', err);
          reject(err);
        }, { timeout: 10000 });
      } else {
        reject(new Error('no geolocation'));
      }
    });
  }

  function scheduleNotifications() {
    if (!isNative() || !state.settings.notificationsEnabled) return;
    var times = getTodayTimes();
    if (!times) return;
    var LN = window.Capacitor.Plugins.LocalNotifications;
    if (!LN) return;
    var order = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
    LN.requestPermissions().then(function () {
      var notifications = order.map(function (key, i) {
        var d = times[key];
        return {
          id: i + 1,
          title: t('appName'),
          body: t(key),
          schedule: { on: { hour: d.getHours(), minute: d.getMinutes() }, allowWhileIdle: true },
        };
      });
      LN.cancel({ notifications: order.map(function (_, i) { return { id: i + 1 }; }) }).catch(function () {});
      LN.schedule({ notifications: notifications });
    });
  }

  // Weekly digest notification (id 100), scheduled to repeat every Sunday
  // evening. Its body reflects the rolling last-7-days count as of the most
  // recent app open — there is no backend, so it can go slightly stale if
  // the app isn't opened for a while (refreshes every time it is).
  function scheduleWeeklyDigest() {
    if (!isNative() || !state.settings.notificationsEnabled) return;
    var LN = window.Capacitor.Plugins.LocalNotifications;
    if (!LN) return;
    var summary = Store.trailingWeekSummary(state);
    LN.requestPermissions().then(function () {
      LN.cancel({ notifications: [{ id: 100 }] }).catch(function () {});
      LN.schedule({
        notifications: [{
          id: 100,
          title: t('weeklyAlertTitle'),
          body: weeklyAlertText(summary),
          schedule: { on: { weekday: 1, hour: 20, minute: 0 }, allowWhileIdle: true },
        }],
      });
    });
  }

  function scheduleAllNotifications() {
    scheduleNotifications();
    scheduleWeeklyDigest();
  }

  function weeklyAlertText(summary) {
    if (summary.missed <= 0) return t('weeklyAlertGood');
    return t('weeklyAlertBody')
      .replace('{missed}', summary.missed)
      .replace('{done}', summary.done)
      .replace('{total}', summary.total);
  }

  // Compares the current calendar week against the last one we alerted for.
  // On first-ever run it just records a baseline silently (no false alarm).
  function checkWeeklyAlert() {
    var monday = Store.weekStart(new Date());
    var mondayKey = Store.dateKey(monday);
    if (state.settings.lastWeeklyAlertWeek === mondayKey) return;

    if (state.settings.lastWeeklyAlertWeek) {
      var prevMonday = new Date(monday);
      prevMonday.setDate(prevMonday.getDate() - 7);
      var summary = Store.weekSummary(state, prevMonday);
      if (summary.trackedDays > 0) {
        pendingWeeklyAlert = summary;
      }
    }
    state.settings.lastWeeklyAlertWeek = mondayKey;
    persist();
  }

  function renderWeeklyAlertBanner() {
    var el = els.weeklyAlertBanner;
    if (!pendingWeeklyAlert) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML =
      '<div class="weekly-alert-text">' +
      '<div class="weekly-alert-title">' + t('weeklyAlertTitle') + '</div>' +
      '<div>' + weeklyAlertText(pendingWeeklyAlert) + '</div>' +
      '</div>' +
      '<button class="weekly-alert-close" id="weeklyAlertClose">✕</button>';
    document.getElementById('weeklyAlertClose').addEventListener('click', function () {
      pendingWeeklyAlert = null;
      renderWeeklyAlertBanner();
    });
  }

  // ---------- rendering ----------
  function switchTab(tab) {
    currentTab = tab;
    els.tabBtns.forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    Object.keys(els.views).forEach(function (k) {
      els.views[k].classList.toggle('hidden', k !== tab);
    });
    render();
  }

  function render() {
    els.appTitle.textContent = t('appName');
    var streaks = Store.computeStreaks(state);
    els.streakBadge.textContent = '🔥 ' + streaks.current + ' ' + t('days');
    els.tabBtns.forEach(function (btn) {
      btn.querySelector('span').textContent = t('tab' + capitalize(btn.dataset.tab));
    });
    renderWeeklyAlertBanner();
    if (currentTab === 'today') renderToday();
    else if (currentTab === 'history') renderHistory();
    else renderSettings();
  }

  function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  function renderToday() {
    var el = els.views.today;
    var key = Store.dateKey(new Date());
    var day = Store.getDay(state, key);
    var times = getTodayTimes();

    var html = '';
    html += '<div class="card-title">' + t('prayers') + '</div>';
    if (!times) {
      html += '<p class="hint">' + t('noLocation') + '</p>';
    } else {
      html += '<ul class="check-list">';
      Store.PRAYER_KEYS.forEach(function (pk) {
        var checked = !!day.prayers[pk];
        html +=
          '<li class="check-item' + (checked ? ' done' : '') + '">' +
          '<label>' +
          '<input type="checkbox" data-prayer="' + pk + '" ' + (checked ? 'checked' : '') + '>' +
          '<span class="check-name">' + t(pk) + '</span>' +
          '<span class="check-time">' + fmtTime(times[pk]) + '</span>' +
          '</label></li>';
      });
      html += '</ul>';
      if (Store.isDayComplete(day)) {
        html += '<p class="banner">' + t('allPrayersDone') + '</p>';
      }
    }

    html += '<div class="card-title">' + t('deeds') + '</div><ul class="check-list">';
    Store.allDeeds(state).forEach(function (deed) {
      var checked = !!day.deeds[deed.id];
      var label = I18n.lang === 'uz' ? deed.uz : deed.en;
      html +=
        '<li class="check-item' + (checked ? ' done' : '') + '">' +
        '<label>' +
        '<input type="checkbox" data-deed="' + deed.id + '" ' + (checked ? 'checked' : '') + '>' +
        '<span class="check-name">' + label + '</span>' +
        '</label></li>';
    });
    html += '</ul>';

    el.innerHTML = html;

    el.querySelectorAll('[data-prayer]').forEach(function (input) {
      input.addEventListener('change', function () {
        day.prayers[input.dataset.prayer] = input.checked;
        persist();
        scheduleAllNotifications();
        render();
      });
    });
    el.querySelectorAll('[data-deed]').forEach(function (input) {
      input.addEventListener('change', function () {
        day.deeds[input.dataset.deed] = input.checked;
        persist();
        render();
      });
    });
  }

  function renderHistory() {
    var el = els.views.history;
    var streaks = Store.computeStreaks(state);
    var year = historyMonth.getFullYear();
    var month = historyMonth.getMonth();
    var grid = Store.monthGrid(state, year, month);
    var monthLabel = historyMonth.toLocaleDateString(I18n.lang === 'uz' ? 'uz-UZ' : 'en-US', { month: 'long', year: 'numeric' });
    var firstDow = new Date(year, month, 1).getDay();

    var html = '';
    html += '<div class="stats-row">';
    html += '<div class="stat-box"><div class="stat-value">' + streaks.current + '</div><div class="stat-label">' + t('streakCurrent') + '</div></div>';
    html += '<div class="stat-box"><div class="stat-value">' + streaks.best + '</div><div class="stat-label">' + t('streakBest') + '</div></div>';
    html += '</div>';

    html += '<div class="month-nav">';
    html += '<button id="prevMonth" class="icon-btn">‹</button>';
    html += '<span class="month-label">' + monthLabel + '</span>';
    html += '<button id="nextMonth" class="icon-btn">›</button>';
    html += '</div>';

    html += '<div class="cal-grid">';
    for (var i = 0; i < firstDow; i++) html += '<div class="cal-cell empty"></div>';
    grid.forEach(function (d) {
      var level = d.pct === 0 ? 0 : d.pct < 1 ? 1 : 2;
      html += '<div class="cal-cell level-' + level + '" title="' + d.done + '/' + d.total + '">' + d.date.getDate() + '</div>';
    });
    html += '</div>';

    html += '<div class="card-title">' + t('achievements') + '</div>';
    var months = Store.recentMonths(state, 3);
    var monthNames = months.map(function (m, i) {
      if (i === 0) return t('thisMonthLabel');
      if (i === 1) return t('lastMonthLabel');
      return i + ' ' + t('monthsAgoLabel');
    });
    html += '<div class="achv-list">';
    months.forEach(function (m, i) {
      var pct = Math.round(m.pct * 100);
      html +=
        '<div class="achv-row">' +
        '<span class="achv-label">' + monthNames[i] + '</span>' +
        '<div class="achv-bar-track"><div class="achv-bar-fill" style="width:' + pct + '%"></div></div>' +
        '<span class="achv-pct">' + pct + '%</span>' +
        '</div>';
    });
    html += '</div>';

    el.innerHTML = html;
    document.getElementById('prevMonth').addEventListener('click', function () {
      historyMonth = new Date(year, month - 1, 1);
      renderHistory();
    });
    document.getElementById('nextMonth').addEventListener('click', function () {
      historyMonth = new Date(year, month + 1, 1);
      renderHistory();
    });
  }

  function renderSettings() {
    var el = els.views.settings;
    var loc = state.settings.location;
    var html = '';

    html += '<div class="card-title">' + t('settingsLang') + '</div>';
    html += '<div class="btn-row">';
    ['uz', 'en'].forEach(function (l) {
      html += '<button class="choice-btn' + (I18n.lang === l ? ' active' : '') + '" data-lang="' + l + '">' + l.toUpperCase() + '</button>';
    });
    html += '</div>';

    html += '<div class="card-title">' + t('settingsLocation') + '</div>';
    html += '<p class="hint">' + (hasLocation() ? loc.lat.toFixed(4) + ', ' + loc.lon.toFixed(4) : t('noLocation')) + '</p>';
    if (locationError) html += '<p class="hint hint-error">' + t('locationError') + '</p>';
    html += '<button id="detectLoc" class="primary-btn">' + t('useLocation') + '</button>';
    html += '<div class="manual-loc">';
    html += '<input type="number" step="0.0001" id="latInput" placeholder="' + t('latitude') + '" value="' + (loc.lat != null ? loc.lat : '') + '">';
    html += '<input type="number" step="0.0001" id="lonInput" placeholder="' + t('longitude') + '" value="' + (loc.lon != null ? loc.lon : '') + '">';
    html += '<button id="saveLoc" class="secondary-btn">' + t('save') + '</button>';
    html += '</div>';

    html += '<div class="card-title">' + t('settingsCalcMethod') + '</div>';
    html += '<select id="calcMethod">';
    Adhan.METHODS.forEach(function (m) {
      html += '<option value="' + m + '"' + (state.settings.calcMethod === m ? ' selected' : '') + '>' + m + '</option>';
    });
    html += '</select>';

    html += '<div class="card-title">' + t('settingsMadhab') + '</div>';
    html += '<div class="btn-row">';
    html += '<button class="choice-btn' + (state.settings.asrFactor === 1 ? ' active' : '') + '" data-asr="1">' + t('madhabStandard') + '</button>';
    html += '<button class="choice-btn' + (state.settings.asrFactor === 2 ? ' active' : '') + '" data-asr="2">' + t('madhabHanafi') + '</button>';
    html += '</div>';

    html += '<div class="card-title">' + t('settingsNotifications') + '</div>';
    html += '<label class="switch-row"><span>' + t('notificationsEnable') + '</span>';
    html += '<input type="checkbox" id="notifToggle" ' + (state.settings.notificationsEnabled ? 'checked' : '') + '></label>';
    if (!isNative()) html += '<p class="hint">' + (I18n.lang === 'uz' ? "Ilovada to'liq ishlaydi (brauzerda emas)." : 'Fully works in the installed app (not in the browser).') + '</p>';

    html += '<div class="card-title">' + t('customDeeds') + '</div>';
    html += '<ul class="check-list">';
    (state.settings.customDeeds || []).forEach(function (deed) {
      html += '<li class="check-item"><span class="check-name">' + (I18n.lang === 'uz' ? deed.uz : deed.en) + '</span>' +
        '<button class="text-btn" data-remove-deed="' + deed.id + '">' + t('remove') + '</button></li>';
    });
    html += '</ul>';
    html += '<div class="manual-loc">';
    html += '<input type="text" id="newDeedName" placeholder="' + t('deedNamePlaceholder') + '">';
    html += '<button id="addDeed" class="secondary-btn">' + t('addDeed') + '</button>';
    html += '</div>';

    el.innerHTML = html;

    el.querySelectorAll('[data-lang]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.settings.lang = btn.dataset.lang;
        I18n.setLang(state.settings.lang);
        persist();
        render();
      });
    });
    document.getElementById('detectLoc').addEventListener('click', function () {
      var btn = document.getElementById('detectLoc');
      btn.textContent = t('locating');
      locationError = false;
      detectLocation().then(function (coords) {
        state.settings.location = { lat: coords.lat, lon: coords.lon, auto: true };
        todayTimesCache = null;
        persist();
        scheduleAllNotifications();
        render();
      }).catch(function () {
        locationError = true;
        renderSettings();
      });
    });
    document.getElementById('saveLoc').addEventListener('click', function () {
      var lat = parseFloat(document.getElementById('latInput').value);
      var lon = parseFloat(document.getElementById('lonInput').value);
      if (!isNaN(lat) && !isNaN(lon)) {
        state.settings.location = { lat: lat, lon: lon, auto: false };
        todayTimesCache = null;
        persist();
        scheduleAllNotifications();
        render();
      }
    });
    document.getElementById('calcMethod').addEventListener('change', function (e) {
      state.settings.calcMethod = e.target.value;
      todayTimesCache = null;
      persist();
      scheduleAllNotifications();
    });
    el.querySelectorAll('[data-asr]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.settings.asrFactor = parseInt(btn.dataset.asr, 10);
        todayTimesCache = null;
        persist();
        scheduleAllNotifications();
        renderSettings();
      });
    });
    document.getElementById('notifToggle').addEventListener('change', function (e) {
      state.settings.notificationsEnabled = e.target.checked;
      persist();
      if (e.target.checked) scheduleAllNotifications();
    });
    document.getElementById('addDeed').addEventListener('click', function () {
      var input = document.getElementById('newDeedName');
      var name = input.value.trim();
      if (!name) return;
      var id = 'custom_' + Date.now();
      state.settings.customDeeds.push({ id: id, uz: name, en: name });
      persist();
      renderSettings();
    });
    el.querySelectorAll('[data-remove-deed]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.dataset.removeDeed;
        state.settings.customDeeds = state.settings.customDeeds.filter(function (d) { return d.id !== id; });
        persist();
        renderSettings();
      });
    });
  }

  // ---------- init ----------
  els.tabBtns.forEach(function (btn) {
    btn.addEventListener('click', function () { switchTab(btn.dataset.tab); });
  });

  checkWeeklyAlert();

  if (state.settings.location.auto && !hasLocation()) {
    detectLocation().then(function (coords) {
      state.settings.location.lat = coords.lat;
      state.settings.location.lon = coords.lon;
      persist();
      scheduleAllNotifications();
      render();
    }).catch(function () {
      locationError = true;
    });
  } else {
    scheduleAllNotifications();
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(function () {});
  }

  switchTab('today');
})();
