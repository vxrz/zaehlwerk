// Test helper (see pg-sync.fixture.ts): owns one pg connection in a worker
// thread and answers statements to a thread that blocks on Atomics.wait.
import { Buffer } from 'node:buffer';
import { parentPort, workerData } from 'node:worker_threads';
import pg from 'pg';

const INT8 = 20;
const { url, reply, flag } = workerData;
const signal = new Int32Array(flag);

// int8 as a number when safe, a bigint otherwise: what pgAsync returns.
const types = {
  getTypeParser: (oid, format) =>
    oid === INT8
      ? (text) =>
          Number.isSafeInteger(Number(text)) ? Number(text) : BigInt(text)
      : pg.types.getTypeParser(oid, format),
};

// A failed connect or a dropped connection is answered as an error to
// every call, so a test run fails fast instead of waiting on Atomics.wait.
let broken;
const client = new pg.Client({ connectionString: url });
client.on('error', (e) => (broken ??= e));
const ready = client.connect().catch((e) => (broken ??= e));

parentPort.on('message', async ({ text, values }) => {
  let out;
  try {
    await ready;
    if (broken) throw broken;
    const r = await client.query({
      text,
      values: values.map((v) => (v instanceof Uint8Array ? Buffer.from(v) : v)),
      types,
    });
    out = { rows: r.rows, rowCount: r.rowCount ?? 0 };
  } catch (e) {
    out = { error: { message: e.message, code: e.code } };
  }
  reply.postMessage(out);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
});
