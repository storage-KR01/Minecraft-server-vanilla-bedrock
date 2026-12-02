// The tag of the lines the add-on writes to the Content Log. It is the name of the add-on, the same as the tag of its chat lines (chat.js CHAT_PREFIX), so a player or a
// maintainer reading the log knows whose line it is. The release build writes `<tag> loaded (scripts evaluated in ... ms)` when the
// world loads, a line when the saved ids are listed, the minimap's work and the profile every 30 seconds and a line per live map session;
// errors go through the limiter of report.js (an error, once, and held back when it repeats); the development tools in scripts/dev write their own.
export const LOG_TAG = '[Minimap 3D & Compass]';
