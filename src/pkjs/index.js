// Phone-side (PebbleKit JS). Clay renders the settings page and sends the
// chosen values to the watch; weather.js gets the weather; the moddable proxy
// does the startup handshake with the watch.
// Clay is wrapped in try/catch so a Clay failure can't take the weather
// down with it.
var clay;
try {
  var Clay = require('@rebble/clay');
  var clayConfig = require('./config');
  clay = new Clay(clayConfig);   // auto-registers showConfiguration + webviewclosed
  // Custom clickable image picker for the Yoshi color (type "yoshicolor" in
  // config.js). Must be registered before the page is built (i.e. now, at app
  // start, well before the user opens settings).
  clay.registerComponent(require('./yoshiColorPicker'));
} catch (e) {}

var moddableProxy = require("@moddable/pebbleproxy");
var weather = require('./weather');

function updateWeather() {
  try { weather.update(); } catch (e) { console.log('weather: ' + e); }
}

Pebble.addEventListener('ready', function (e) {
  moddableProxy.readyReceived(e);      // the watch waits for this before it sends anything
  updateWeather();
});
Pebble.addEventListener('appmessage', function (e) {
  if (e.payload && e.payload.WeatherRequest !== undefined) updateWeather();
  else moddableProxy.appMessageReceived(e);
});
