'use strict';
// The head-up display does not depend on the app's theme: every check of test_redline_hud.js again in the modern one.
process.env.MGU_APP_THEME = 'modern';
require('./test_redline_hud');
