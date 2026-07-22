// Self-contained prayer-time (adhan) calculator based on the standard
// solar-position astronomical method used by most prayer-time apps.
// No network access required — works fully offline.
(function (global) {
  var METHODS = {
    MWL: { fajr: 18, isha: 17 },
    ISNA: { fajr: 15, isha: 15 },
    Egypt: { fajr: 19.5, isha: 17.5 },
    Makkah: { fajr: 18.5, isha: '90min' },
    Karachi: { fajr: 18, isha: 18 },
  };

  function dsin(d) { return Math.sin((d * Math.PI) / 180); }
  function dcos(d) { return Math.cos((d * Math.PI) / 180); }
  function dtan(d) { return Math.tan((d * Math.PI) / 180); }
  function darcsin(x) { return (Math.asin(x) * 180) / Math.PI; }
  function darccos(x) { return (Math.acos(x) * 180) / Math.PI; }
  function darctan2(y, x) { return (Math.atan2(y, x) * 180) / Math.PI; }
  function darccot(x) { return (Math.atan(1 / x) * 180) / Math.PI; }
  function fixAngle(a) { a = a % 360; return a < 0 ? a + 360 : a; }
  function fixHour(h) { h = h % 24; return h < 0 ? h + 24 : h; }

  function julianDate(year, month, day) {
    if (month <= 2) { year -= 1; month += 12; }
    var A = Math.floor(year / 100);
    var B = 2 - A + Math.floor(A / 4);
    return (
      Math.floor(365.25 * (year + 4716)) +
      Math.floor(30.6001 * (month + 1)) +
      day + B - 1524.5
    );
  }

  function sunPosition(jd) {
    var D = jd - 2451545.0;
    var g = fixAngle(357.529 + 0.98560028 * D);
    var q = fixAngle(280.459 + 0.98564736 * D);
    var L = fixAngle(q + 1.915 * dsin(g) + 0.02 * dsin(2 * g));
    var e = 23.439 - 0.00000036 * D;
    var RA = fixHour(darctan2(dcos(e) * dsin(L), dcos(L)) / 15);
    var eqt = q / 15 - RA;
    var decl = darcsin(dsin(e) * dsin(L));
    return { declination: decl, equation: eqt };
  }

  // hours from solar noon at which the sun reaches `angle` degrees
  // below the horizon (angle should be positive for below-horizon angles)
  function hourAngle(angle, lat, decl) {
    var term = (-dsin(angle) - dsin(decl) * dsin(lat)) / (dcos(decl) * dcos(lat));
    term = Math.max(-1, Math.min(1, term));
    return darccos(term) / 15;
  }

  function asrHourAngle(factor, lat, decl) {
    var altitude = darccot(factor + dtan(Math.abs(lat - decl)));
    var term = (dsin(altitude) - dsin(decl) * dsin(lat)) / (dcos(decl) * dcos(lat));
    term = Math.max(-1, Math.min(1, term));
    return darccos(term) / 15;
  }

  // `hours` is a local wall-clock hour value (already timezone-adjusted by
  // the caller), so this must use local Date setters, not UTC ones.
  function timeToDate(baseDate, hours) {
    if (isNaN(hours)) return null;
    var d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
    d.setMinutes(Math.round(hours * 60));
    return d;
  }

  // date: JS Date (local calendar date used); lat/lon: degrees; tzOffset: hours east of UTC
  // method: one of METHODS keys; asrFactor: 1 (Shafi'i/standard) or 2 (Hanafi)
  function computeTimes(date, lat, lon, tzOffset, method, asrFactor) {
    method = METHODS[method] ? method : 'MWL';
    asrFactor = asrFactor || 1;
    var cfg = METHODS[method];
    var jd = julianDate(date.getFullYear(), date.getMonth() + 1, date.getDate()) - lon / (15 * 24);

    function computeFor(jdVal) {
      var sun = sunPosition(jdVal);
      var decl = sun.declination;
      var eqt = sun.equation;
      var dhuhr = 12 - eqt;
      var sunriseHA = hourAngle(0.833, lat, decl);
      var fajrHA = hourAngle(cfg.fajr, lat, decl);
      var ishaHA = cfg.isha === '90min' ? null : hourAngle(cfg.isha, lat, decl);
      var asrHA = asrHourAngle(asrFactor, lat, decl);
      return {
        fajr: dhuhr - fajrHA,
        sunrise: dhuhr - sunriseHA,
        dhuhr: dhuhr,
        asr: dhuhr + asrHA,
        sunset: dhuhr + sunriseHA,
        isha: ishaHA === null ? null : dhuhr + ishaHA,
      };
    }

    var t = computeFor(jd);
    if (t.isha === null) {
      t.isha = t.sunset + 90 / 60; // Makkah: 90 min after sunset
    }

    var tzAdjust = tzOffset - lon / 15;
    var out = {};
    ['fajr', 'sunrise', 'dhuhr', 'asr', 'sunset', 'isha'].forEach(function (k) {
      out[k] = timeToDate(date, fixHour(t[k] + tzAdjust));
    });
    out.maghrib = out.sunset;
    return out;
  }

  global.Adhan = { computeTimes: computeTimes, METHODS: Object.keys(METHODS) };
})(window);
