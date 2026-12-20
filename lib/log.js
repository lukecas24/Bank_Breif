// Allowlisted logging: only these fields ever reach the console.
const ALLOW = ['item_id', 'error_type', 'error_code', 'request_id', 'status', 'count', 'source', 'duration_ms'];

const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

function pick(obj) {
  const out = {};
  if (obj && typeof obj === 'object') for (const k of ALLOW) if (isScalar(obj[k])) out[k] = obj[k];
  return out;
}

function fromError(err) {
  if (!err || typeof err !== 'object') return {};
  const body = err.body && typeof err.body === 'object' ? err.body : {};
  const out = pick({
    error_type: body.error_type,
    error_code: body.error_code,
    request_id: err.requestId ?? body.request_id,
    status: err.statusCode,
  });
  return out;
}

const line = (level, msg, fields) => JSON.stringify({ level, msg: String(msg), ...fields });

export const log = {
  info(msg, fields) {
    console.log(line('info', msg, pick(fields)));
  },
  error(msg, err, fields) {
    console.error(line('error', msg, { ...fromError(err), ...pick(fields) }));
  },
};
