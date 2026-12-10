// @sim-sdk 1
// One entry point for the whole project: give it a design spec OR a BOM, one run, one answer.
//   spec_text -> HW Design Pipeline v2 (requirements -> architecture -> parts -> electrical/interface/power
//                checks -> BOM -> DigiKey review + fix loop -> sign-off -> learned company_rules)
//   bom_csv   -> BOM Review Stage (DigiKey lookup + company_rules scoring -> Claude-picked fixes -> re-check)
//   bom_csv + previous_bom_csv -> the same BOM review on the edited BOM, then Diff BOM + Claude judge every change
//                (valid / invalid / needs_review) against the DigiKey review and the rest of the BOM.
// When both are given, the BOM wins. The reply is the child's own reply plus `mode`.
import {
  agent,
  codeFile,
  condition,
  fn,
  js,
  response,
  runWorkflow,
  trigger,
  workflow,
} from '@sim/workflow-sdk'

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
        previous_bom_csv: 'string',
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
      inputMapping: {
        bom_csv: start.bom_csv,
        build_qty: start.build_qty,
        min_stock: start.min_stock,
      },
    })
    route.bom.to(bomReview)
    const design = runWorkflow('HW Design Pipeline v2', {
      workflowId: '30dc880a-5880-4ca0-a93c-7364061db9ae',
      inputMapping: {
        run_id: start.run_id,
        build_qty: start.build_qty,
        min_stock: start.min_stock,
        spec_text: start.spec_text,
        case_label: start.case_label,
        unattended: start.unattended,
        max_retries: start.max_retries,
        final_review: start.final_review,
        seed_regulator: start.seed_regulator,
      },
    })
    route.spec.to(design)
    const missing = response('Missing Input', {
      body: { error: 'Give spec_text (a design description) or bom_csv (a BOM as CSV).' },
      status: 400,
    })
    route.else.to(missing)
    const hasPrevious = condition('Edited BOM?', {
      edited: js`String(${start.previous_bom_csv} ?? '').trim().length > 0`,
      else: true,
    })
    bomReview.to(hasPrevious)
    const diffBom = fn('Diff BOM', { code: codeFile('./functions/diff-bom.js') })
    hasPrevious.edited.to(diffBom)
    const changeReview = agent('Change Review', {
      messages: [
        {
          role: 'system',
          content:
            'You are a senior hardware engineer reviewing edits to a production BOM before it is released. You are strict: a change is valid only if the new part fits the design and the supply-chain review passes. Reply with JSON only.',
        },
        { role: 'user', content: diffBom.result.prompt },
      ],
      model: 'claude-opus-5-5',
    })
    diffBom.to(changeReview)
    const merge = fn('Merge Result', { code: codeFile('./functions/merge.js') })
    design.to(merge)
    hasPrevious.else.to(merge)
    changeReview.to(merge)
    const done = response('Response', { body: merge.result })
    merge.to(done)
  }
)
