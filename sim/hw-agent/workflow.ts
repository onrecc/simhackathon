// @sim-sdk 1
// One entry point for the whole project: give it a design spec OR a BOM, one run, one answer.
//   spec_text -> HW Design Pipeline v2 (requirements -> architecture -> parts -> electrical/interface/power
//                checks -> BOM -> DigiKey review + fix loop -> sign-off -> learned company_rules)
//   bom_csv   -> BOM Review Stage (DigiKey lookup + company_rules scoring -> Claude-picked fixes -> re-check)
// When both are given, the BOM wins. The reply is the child's own reply plus `mode`.
import { condition, fn, js, response, runWorkflow, trigger, workflow } from '@sim/workflow-sdk'

export default workflow(
  'HW Agent (spec or BOM)',
  {
    description:
      'Single entry point: a design spec runs the full HW Design Pipeline v2; a BOM CSV runs the BOM Review Stage (DigiKey + company rules + Claude fixes). Unattended by default.',
  },
  () => {
    const start = trigger.start('Start', {
      inputFormat: {
        spec_text: 'string',
        bom_csv: 'string',
        build_qty: { type: 'number', value: '100' },
        max_retries: { type: 'number', value: '3' },
        unattended: { type: 'boolean', value: 'true' },
        final_review: { type: 'boolean', value: 'false' },
        case_label: 'string',
        seed_regulator: 'string',
        min_stock: { type: 'number', value: '100' },
        run_id: 'string',
      },
    })
    const route = condition('Spec or BOM', {
      bom: js`String(${start.bom_csv} ?? '').trim().length > 0`,
      spec: js`String(${start.spec_text} ?? '').trim().length > 0`,
      else: true,
    })
    start.to(route)
    const bomReview = runWorkflow('BOM Review Stage', {
      workflowId: 'e3afa272-5c16-44a7-b282-645e9448f83e',
      inputMapping: { bom_csv: start.bom_csv, build_qty: start.build_qty },
    })
    route.bom.to(bomReview)
    const design = runWorkflow('HW Design Pipeline v2', {
      workflowId: '30dc880a-5880-4ca0-a93c-7364061db9ae',
      inputMapping: {
        spec_text: start.spec_text,
        build_qty: start.build_qty,
        max_retries: start.max_retries,
        unattended: start.unattended,
        final_review: start.final_review,
        case_label: start.case_label,
        seed_regulator: start.seed_regulator,
        min_stock: start.min_stock,
        run_id: start.run_id,
      },
    })
    route.spec.to(design)
    const missing = response('Missing Input', {
      body: { error: 'Give spec_text (a design description) or bom_csv (a BOM as CSV).' },
      status: 400,
    })
    route.else.to(missing)
    const merge = fn('Merge Result', {
      code: js`const b = ${bomReview.result};
const d = ${design.result};
const pick = (r) => (r && typeof r === 'object' && r.data && typeof r.data === 'object' ? r.data : r);
if (b) return { mode: 'bom', ...pick(b) };
if (d) return { mode: 'spec', ...pick(d) };
return { mode: 'error', error: 'child workflow returned nothing' };`,
    })
    bomReview.to(merge)
    design.to(merge)
    const done = response('Response', { body: merge.result })
    merge.to(done)
  }
)
