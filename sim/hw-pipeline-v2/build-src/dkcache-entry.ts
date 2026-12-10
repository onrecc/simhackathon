// Tiny helper bundle (global DKCACHE) prepended to functions/review-stage.js so it can share digikey_cache:
// the same sha1 keys and slimmed rows as src/digikey.ts. Rebuilt by build-fix.ts.
export { sha1Hex } from "../../../src/sha1.ts";
export { slimResponse } from "../../../src/digikey.ts";
