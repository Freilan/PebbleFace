// Weather, phone side. The watch asks (WeatherRequest) and gets one small
// message back: WeatherTemp in tenths of a degree C, and WeatherCode (WMO,
// plus 100 at night so the watch can show the moon).
//
// Why here and not on the watch: watch-side location goes through the phone's
// continuous tracking, which can take minutes and ignores maximumAge. The
// one-shot call below accepts the phone's recent fix, so it can answer at once.
// It also leaves the watch with a single message to send, so none can collide.
'use strict';

var FRESH = 10 * 60 * 1000;       // reuse a report this recent
var busySince = 0, retryTimer = null, retryIn = 30000;

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}

function send(report, tries) {
  Pebble.sendAppMessage({ WeatherTemp: report.temp, WeatherCode: report.code }, function () {
    console.log('weather: sent to watch');
  }, function () {
    console.log('weather: watch did not take it');
    if (tries > 1) setTimeout(function () { send(report, tries - 1); }, 2000);
  });
}

// Calls done(report), or done(null) if it fails or takes over 20 seconds.
function fetchReport(place, done) {
  var xhr = new XMLHttpRequest(), finished = false;
  function finish(report) {
    if (finished) return;
    finished = true;
    done(report);
  }
  xhr.onload = function () {
    var now = null;
    try { now = JSON.parse(xhr.responseText).current; } catch (e) {}
    if (now && typeof now.temperature_2m === 'number' && typeof now.weather_code === 'number')
      finish({ temp: Math.round(now.temperature_2m * 10), code: now.weather_code + (now.is_day === 0 ? 100 : 0), time: Date.now() });
    else {
      console.log('weather: bad answer, status ' + xhr.status);
      finish(null);
    }
  };
  xhr.onerror = function () {
    console.log('weather: network error');
    finish(null);
  };
  setTimeout(function () { finish(null); }, 20000);
  xhr.open('GET', 'https://api.open-meteo.com/v1/forecast?latitude=' + place.lat +
    '&longitude=' + place.lon + '&current=temperature_2m,weather_code,is_day', true);
  xhr.send();
}

function update() {
  var now = Date.now(), last = load('yoshiWeather');
  if (last && now >= last.time && now - last.time < FRESH) {
    send(last, 3);
    return;
  }
  if (busySince && now - busySince < 60000) return;
  busySince = now;

  // Start with the last known place while the phone checks for a new one.
  var place = load('yoshiPlace'), pending = 1, got = false;
  function settle() {
    if (--pending) return;
    busySince = 0;
    if (got) {
      retryIn = 30000;
      return;
    }
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(update, retryIn);
    retryIn = Math.min(retryIn * 2, 15 * 60 * 1000);
  }
  function fetchFor(where) {
    place = where;
    pending++;
    fetchReport(where, function (report) {
      if (report && where === place) {      // else: we've moved, a newer one is coming
        got = true;
        store('yoshiWeather', report);
        send(report, 3);
      }
      settle();
    });
  }
  if (place) fetchFor(place);

  navigator.geolocation.getCurrentPosition(function (position) {
    var lat = Number(position.coords.latitude.toFixed(2));
    var lon = Number(position.coords.longitude.toFixed(2));
    if (!place || Math.abs(place.lat - lat) > 0.05 || Math.abs(place.lon - lon) > 0.05) {
      var where = { lat: lat, lon: lon };
      store('yoshiPlace', where);
      fetchFor(where);
    }
    settle();
  }, function (error) {
    console.log('weather: no location (' + (error && error.message) + ')');
    settle();
  }, { enableHighAccuracy: false, maximumAge: 60 * 60 * 1000, timeout: 15000 });
}

module.exports = { update: update };
