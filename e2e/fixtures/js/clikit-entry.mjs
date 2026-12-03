// clikit-entry.mjs: the 3-line entry module the JS program contract promises
import { main } from './clikit-app.mjs';
export default (io, args) => main(io, args);
