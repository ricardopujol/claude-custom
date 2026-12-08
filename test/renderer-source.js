'use strict';
/**
 * The page's source as the wiring tests read it.
 *
 * app/renderer.js is loaded by a real window, so most tests that pin a fact about it read it as text. This is the one place that
 * says which file that text comes from: when a block moves out of renderer.js, the move re-points here, not in sixty tests.
 * Flat in test/ (no subfolders: test/renderer-scope.test.js walks it), and not a *.test.js file, so the runner doesn't run it.
 * The mirror of test/main-source.js for the main process.
 *
 *   rendererSource()   app/renderer.js, CRLF-normalised
 *   dockProbeSource()  app/dock-probe.js, the ?probe=1 dock driver renderer.js installs, CRLF-normalised
 */
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..', 'app');
const read = (name) => fs.readFileSync(path.join(APP, name), 'utf8').replace(/\r\n/g, '\n');

/** app/renderer.js. */
const rendererSource = () => read('renderer.js');

/** app/dock-probe.js: the probe actions verify/ runs in the page. */
const dockProbeSource = () => read('dock-probe.js');

module.exports = { rendererSource, dockProbeSource };
