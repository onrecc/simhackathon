// @sim-sdk 1
import { agent, codeFile, fn, loop, response, table, trigger, workflow } from '@sim/workflow-sdk'

export default workflow(
  'BOM Review Stage',
  {
    description:
      'Review stage: DigiKey lookup -> red/yellow/green scoring with company_rules -> Claude picks form-fit-function swaps for red lines -> re-check -> fixed BOM. Unattended; callable as a child workflow from HW Design Pipeline.',
  },
  () => {
    const start = trigger.start('Start', {
      inputFormat: {
        bom_csv: { type: 'string' },
        build_qty: { type: 'number', value: '100' },
        min_stock: { type: 'number', value: '100' },
      },
      runMetadata: false,
    })
    const loadRules = table.queryRows('Load Rules', { tableId: table('company_rules') })
    start.to(loadRules)
    const prepare = fn('Prepare', { code: codeFile('./functions/prepare.js') })
    loadRules.to(prepare)
    const eachRedLine = loop.forEach(
      'Each Red Line',
      { collection: prepare.result.redLines },
      (p) => {
        const pickPart = agent('Pick Part', {
          messages: [
            {
              role: 'system',
              content:
                'You are a senior hardware component engineer reviewing a production BOM. You only choose parts from the candidate list you are given.',
            },
            { role: 'user', content: p.currentItem.prompt },
          ],
          model: 'claude-opus-5-5',
        })
        p.to(pickPart)
        const recheck = fn('Recheck', { code: codeFile('./functions/recheck.js') })
        pickPart.to(recheck)
      }
    )
    prepare.to(eachRedLine)
    const finalize = fn('Finalize', { code: codeFile('./functions/finalize.js') })
    eachRedLine.to(finalize)
    const response2 = response('Response', { body: finalize.result })
    finalize.to(response2)
  }
)
