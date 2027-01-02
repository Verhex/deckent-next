import { AuditApplication } from '#engine/index.js';

// Stop the real CLI between the durable file journal and its audit seal.
const record = AuditApplication.prototype.record;
AuditApplication.prototype.record = function (event) {
  if (event.subject.kind === 'delivery-rolled-back') process.kill(process.pid, 'SIGKILL');
  return record.call(this, event);
};
