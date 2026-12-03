// snake.web.mjs: the 3-line entry module the JS program contract promises
import { main } from './snake.mjs';
export default (io, args) => main(io, args);
