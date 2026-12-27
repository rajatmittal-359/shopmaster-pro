/**
 * How the API leaves when it is told to (27 Dec 2026).
 *
 * WHY
 *   Every deploy stops this process: Docker sends SIGTERM, and with nobody
 *   listening node simply ended, in the middle of whatever it was doing. A
 *   checkout undoes itself, it is one transaction. A cancelled prepaid order
 *   does not - the refund goes out to Razorpay first and the order is saved
 *   after - so the wrong second left money returned on an order that still
 *   looked active.
 *
 * WHAT IT DOES
 *   Takes no new connection, lets the requests in progress finish, closes the
 *   database, goes. With nothing in progress that is instant, so an ordinary
 *   release is no slower than it was.
 *
 * WHY EIGHT SECONDS
 *   Docker waits ten and then kills. Leaving on our own two seconds earlier is
 *   what gets the database closed and the reason into the log. A model call
 *   that needs a minute will not make it; its page already offers a retry.
 */
const LIMIT_MS = 8000;

const after = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value));

/** The function a signal calls. Built apart from the signal so a test can call it. */
const stopper = (server, { closeDb, exit = process.exit, limitMs = LIMIT_MS } = {}) => {
  const stop = async (signal) => {
    console.log(`${signal}: no new requests; finishing the ones in progress`);
    const drained = new Promise((resolve) => server.close(() => resolve(true)));
    // A browser keeps its connection open after the answer, and an open
    // connection keeps the server open. Hang up each one as it falls idle.
    const sweep = setInterval(() => server.closeIdleConnections(), 100);
    const finished = await Promise.race([drained, after(limitMs, false)]);
    clearInterval(sweep);
    if (!finished) console.error(`Still busy after ${limitMs} ms - stopping anyway`);

    let closed = false;
    try {
      closed = await Promise.race([Promise.resolve(closeDb()).then(() => true), after(Math.min(limitMs, 1000), false)]);
    } catch (err) {
      console.error('Closing the database failed:', err.message);
    }
    exit(finished && closed ? 0 : 1);
  };
  // Told twice is still told once.
  let stopping = null;
  return (signal) => {
    stopping = stopping || stop(signal);
    return stopping;
  };
};

/** SIGTERM is Docker's, SIGINT is Ctrl-C at the laptop. */
const stopOnSignals = (server) => {
  const stop = stopper(server, { closeDb: () => require('mongoose').disconnect() });
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
};

module.exports = { stopper, stopOnSignals, LIMIT_MS };
