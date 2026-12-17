'use strict';

const { TextDecoder } = require('node:util');
const { fail, record } = require('../topic-views/contract.js');
const { boundedBody } = require('../topic-views/media.js');

function singleHeader(req, name) {
  const count = req.rawHeaders.filter((v, i) => i % 2 === 0 && v.toLowerCase() === name).length;
  return count > 1 ? null : req.headers[name];
}

function send(res, status, body) {
  res.statusCode = status;
  if (body !== undefined) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
  }
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

async function readJson(req, allowed) {
  if (
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(
      singleHeader(req, 'content-type') || ''
    )
  ) {
    fail('UNSUPPORTED_MEDIA_TYPE', 415);
  }
  const bytes = await boundedBody(req, 1048576);
  let text, body;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail('INVALID_UTF8');
  }
  try {
    body = JSON.parse(text);
  } catch {
    fail('INVALID_JSON');
  }
  if (!record(body) || Object.keys(body).some((key) => !allowed.includes(key))) {
    fail('INVALID_INPUT');
  }
  return body;
}

module.exports.singleHeader = singleHeader;
module.exports.send = send;
module.exports.readJson = readJson;
