# BOM Review Stage (Sim workflow e3afa272)

Exported live source (`GET /api/v2/workflows/{id}/source`, `$ref` / `$env` syntax). Takes a BOM, looks up every line on
DigiKey (cache table `digikey_cache`, backup key on a 429), scores it red / yellow / green with `company_rules`, has Claude
pick drop-in swaps for red lines, re-checks them and returns the fixed BOM with build cost.

Start inputs: `bom_csv`, `build_qty` (default 100), `min_stock` (default 100; replaces the stock rule value for this run).

The function files are generated: edit `src/` and run `npm run build:sim` (writes `sim/blocks/*.js` in Sim's stored
`<block.field>` / `{{SECRET}}` syntax, the form to paste or apply). These files mirror what's live.
