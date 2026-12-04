/** A host in another process for the host socket test: always more recently active than the test's own host. */
import { hostSocket } from '../index.js';

await hostSocket(process.argv[2], { focus: () => ({ selection: ['[Task] B'] }), open: () => {} }, () => 2);
process.send!('ready');
