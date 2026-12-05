const busySessions = new Set();

function acquire(id) {
  const key = String(id);
  if (busySessions.has(key)) {
    return false;
  }
  busySessions.add(key);
  return true;
}

function release(id) {
  busySessions.delete(String(id));
}

function isBusy(id) {
  return busySessions.has(String(id));
}

module.exports = {
  acquire,
  release,
  isBusy
};
