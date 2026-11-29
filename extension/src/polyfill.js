// web3.js and qpt-core expect Node's Buffer.
import { Buffer } from "buffer";
globalThis.Buffer ??= Buffer;
