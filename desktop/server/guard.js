/**
 * Checks for the local /api/* routes.
 * Other websites open in the same browser can also send requests to
 * 127.0.0.1, so only the DroidBridge page itself may use the API.
 */

const DEV_PORT = 5173; // Vite dev server

function localHosts(uiPort) {
  return [uiPort, DEV_PORT].flatMap(port => ['127.0.0.1:' + port, 'localhost:' + port]);
}

/** True for the DroidBridge page and for local tools that are not browsers. */
function isLocalRequest(headers, uiPort) {
  const hosts = localHosts(uiPort);
  // A foreign Host header means a website pointed its own name at this PC.
  if (!hosts.includes(headers.host)) return false;
  if (headers.origin && !hosts.some(host => headers.origin === 'http://' + host)) return false;
  // Image and script tags send no Origin, but browsers mark them here.
  const site = headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

function isValidHost(host) {
  return typeof host === 'string' && host.length <= 253 &&
    /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host) && !host.includes('..');
}

function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/** Returns an error message when a given host or port is unsafe to put in a URL. */
function targetError({ host, port }) {
  if (host && !isValidHost(host)) return 'Invalid host';
  if (port && !isValidPort(Number(port))) return 'Invalid port';
  return null;
}

module.exports = { isLocalRequest, isValidHost, isValidPort, targetError };
