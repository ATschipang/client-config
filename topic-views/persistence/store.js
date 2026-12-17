'use strict';

// One instance and one process own a file. No filesystem lock.
const Datastore = require('@seald-io/nedb');
const path = require('node:path');
const {
  jsonCopy,
  uuid,
  record,
  normalizeEnvelope,
  envelopeSize,
  MAX_STORED_JSON_LENGTH
} = require('../contract.js');
const owned = new Set();
const fileKey = (filename) =>
  process.platform === 'win32' ? path.resolve(filename).toLowerCase() : path.resolve(filename);
const token = (value) => {
  if (!uuid(value)) {
    throw new Error('Invalid UUID');
  }
  return value;
};
function encode(value) {
  const item = jsonCopy(value);
  if (
    !record(item) ||
    ![
      'content,id,ownerId,permissions,revision',
      'content,id,ownerId,permissions,publication,revision'
    ].includes(Object.keys(item).sort().join(',')) ||
    typeof item.ownerId !== 'string' ||
    !Array.isArray(item.permissions) ||
    !record(item.content) ||
    item.content.id !== item.id
  ) {
    throw new Error('Invalid envelope');
  }
  if (Object.hasOwn(item, 'publication')) {
    normalizeEnvelope(item);
  }
  envelopeSize(item);
  return {
    _id: token(item.id),
    revision: token(item.revision),
    ownerId: item.ownerId,
    permissions: item.permissions,
    contentJson: JSON.stringify(item.content),
    ...(Object.hasOwn(item, 'publication') ? { publicationJson: JSON.stringify(item.publication) } : {})
  };
}

function decode(doc) {
  if (doc === null) {
    return null;
  }
  if (
    !record(doc) ||
    ![
      '_id,contentJson,ownerId,permissions,revision',
      '_id,contentJson,ownerId,permissions,publicationJson,revision'
    ].includes(Object.keys(doc).sort().join(',')) ||
    typeof doc.contentJson !== 'string' ||
    doc.contentJson.length > MAX_STORED_JSON_LENGTH ||
    (Object.hasOwn(doc, 'publicationJson') &&
      (typeof doc.publicationJson !== 'string' || doc.publicationJson.length > MAX_STORED_JSON_LENGTH))
  ) {
    throw new Error('Invalid stored envelope');
  }
  const item = {
    id: doc._id,
    revision: doc.revision,
    ownerId: doc.ownerId,
    permissions: doc.permissions,
    content: JSON.parse(doc.contentJson),
    ...(Object.hasOwn(doc, 'publicationJson') ? { publication: JSON.parse(doc.publicationJson) } : {})
  };
  encode(item);
  return jsonCopy(item);
}

class TopicViewStore {
  constructor(filename, { compactBeforeSuccess = false } = {}) {
    this._tail = Promise.resolve();
    this._failure = undefined;
    this._closed = false;
    if (typeof compactBeforeSuccess !== 'boolean') {
      throw new Error('Boolean compactBeforeSuccess required');
    }
    this._compactBeforeSuccess = compactBeforeSuccess;
    this._key = fileKey(filename);
    if (owned.has(this._key)) {
      throw new Error('File already owned in this process');
    }
    owned.add(this._key);
    this._db = new Datastore({
      filename: path.resolve(filename),
      corruptAlertThreshold: 0
    });
    this._ready = this._db
      .loadDatabaseAsync()
      .then(async () => {
        for (const doc of await this._db.findAsync({})) {
          decode(doc);
        }
      })
      .catch((error) => {
        this._failure = error;
        throw error;
      });
    // Allow lazy construction without an unhandled rejection; methods still reject.
    this._ready.catch(() => {});
  }
  _run(operation) {
    if (this._closed) {
      return Promise.reject(new Error('Store closed'));
    }
    const result = this._tail.then(async () => {
      await this._ready;
      if (this._failure) {
        throw this._failure;
      }
      try {
        return await operation();
      } catch (error) {
        this._failure = error;
        throw error;
      }
    });
    this._tail = result.catch(() => {});
    return result;
  }
  async get(id) {
    token(id);
    return this._run(async () => decode(await this._db.findOneAsync({ _id: id })));
  }
  async list() {
    return this._run(async () => (await this._db.findAsync({})).map(decode));
  }
  async insertIfAbsent(item) {
    const doc = encode(item);
    return this._run(async () => {
      try {
        await this._db.insertAsync(doc);
      } catch (error) {
        if (error.errorType === 'uniqueViolated') {
          return false;
        }
        throw error;
      }
      if (this._compactBeforeSuccess) {
        await this._db.compactDatafileAsync();
      }
      return true;
    });
  }
  async compareAndSwap(id, expectedRevision, replacement) {
    token(id);
    token(expectedRevision);
    const doc = replacement === null ? null : encode(replacement);
    if (doc && (doc._id !== id || doc.revision === expectedRevision)) {
      throw new Error('Invalid replacement identity/revision');
    }
    return this._run(async () => {
      const query = { _id: id, revision: expectedRevision };
      const changed =
        doc === null ?
          (await this._db.removeAsync(query, { multi: false })) === 1 :
          (
              await this._db.updateAsync(query, doc, {
                multi: false,
                upsert: false
              })
            ).numAffected === 1;
      if (changed && this._compactBeforeSuccess) {
        await this._db.compactDatafileAsync();
      }
      return changed;
    });
  }
  // Application close, NeDB has no close API or long-lived file handle.
  // Block new calls, await queued operations, compact successfully, release ownership.
  async close() {
    if (this._closed) {
      return;
    }
    this._closed = true;
    try {
      await this._tail;
      await this._ready;
      if (this._failure) {
        throw this._failure;
      }
      await this._db.compactDatafileAsync();
    } finally {
      this._db.stopAutocompaction();
      owned.delete(this._key);
    }
  }
}

module.exports = { TopicViewStore };
