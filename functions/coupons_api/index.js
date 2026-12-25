'use strict';

const { createHandler } = require('./http');
const { connect } = require('./store');

module.exports = createHandler({ connect });
