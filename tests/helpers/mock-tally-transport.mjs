import { beforeEach } from 'node:test';
import { tallyTransport } from '../../bridge/tally-http.mjs';
beforeEach(t => t.mock.method(tallyTransport, 'request', (...args) => globalThis.fetch(...args)));
