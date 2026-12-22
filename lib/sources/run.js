// Runs one source's syncAll under its lock. Returns {busy:true} if already running.
export async function runLocked(source, { repo, now }) {
  const key = 'sync:' + source.id;
  const token = await repo.tryLock(key, 120000);
  if (!token) return { busy: true };
  try {
    return { busy: false, results: await source.syncAll({ now }) };
  } finally {
    await repo.unlock(key, token);
  }
}
