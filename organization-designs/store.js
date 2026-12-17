'use strict';

const Datastore = require('@seald-io/nedb');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { uuid, fail, jsonCopy } = require('../topic-views/contract.js');
const { designCopy, organization, exact } = require('./validation.js');
const owned = new Set();
const id = (org) => createHash('sha256').update(org).digest('hex');
function decode(doc) {
  if (
    !exact(doc, ['_id', 'organization', 'revision', 'designJson']) ||
    !organization(doc.organization) ||
    doc._id !== id(doc.organization) ||
    !uuid(doc.revision) ||
    typeof doc.designJson !== 'string' ||
    doc.designJson.length > 400000
  ) {
    throw Error('Invalid stored organization design');
  }
  const design = JSON.parse(doc.designJson);
  return { revision: doc.revision, design: design === null ? null : designCopy(design) };
}

class OrganizationDesignStore {
  constructor(filename) {
    this._tail = Promise.resolve();
    this._failure = undefined;
    this._closed = false;
    this._key = path.resolve(filename);
    if (process.platform === 'win32') {
      this._key = this._key.toLowerCase();
    }
    if (owned.has(this._key)) {
      throw Error('File already owned in this process');
    }
    owned.add(this._key);
    this._db = new Datastore({ filename: path.resolve(filename), corruptAlertThreshold: 0 });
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
    this._ready.catch(() => {});
  }
  _run(operation) {
    if (this._closed) {
      return Promise.reject(Error('Store closed'));
    }
    const result = this._tail.then(async () => {
      await this._ready;
      if (this._failure) {
        throw this._failure;
      }
      try {
        return await operation();
      } catch (error) {
        if (error.status !== 409) {
          this._failure = error;
        }
        throw error;
      }
    });
    this._tail = result.catch(() => {});
    return result;
  }
  ready() {
    return this._ready;
  }
  get(org) {
    if (!organization(org)) {
      fail();
    }
    return this._run(async () => {
      const doc = await this._db.findOneAsync({ _id: id(org) });
      return doc === null ? { revision: null, design: null } : decode(doc);
    });
  }
  replace(org, expectedRevision, design) {
    if (!organization(org) || (expectedRevision !== null && !uuid(expectedRevision))) {
      fail('EXPECTED_REVISION_REQUIRED');
    }
    const safe = design === null ? null : designCopy(design);
    return this._run(async () => {
      const current = await this._db.findOneAsync({ _id: id(org) });
      if ((current === null ? null : decode(current).revision) !== expectedRevision) {
        fail('CONFLICT', 409);
      }
      const next = {
        _id: id(org),
        organization: org,
        revision: randomUUID(),
        designJson: JSON.stringify(safe)
      };
      if (current === null) {
        await this._db.insertAsync(next);
      } else if (
        (await this._db.updateAsync({ _id: next._id, revision: expectedRevision }, next, { multi: false }))
          .numAffected !== 1
      ) {
        throw Error('Organization design update failed');
      }
      await this._db.compactDatafileAsync();
      return jsonCopy({ revision: next.revision, design: safe });
    });
  }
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

module.exports = { OrganizationDesignStore, decodeDesignRecord: decode };
