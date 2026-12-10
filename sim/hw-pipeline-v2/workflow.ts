// @sim-sdk 1
import {
  agent,
  codeFile,
  condition,
  fn,
  human,
  js,
  loop,
  response,
  t,
  table,
  trigger,
  workflow,
} from '@sim/workflow-sdk'

export default workflow(
  'HW Design Pipeline v2 (CLI)',
  {
    description:
      'Spec -> requirements -> architecture -> parts -> code checks (revise loop) -> DigiKey review -> swaps -> sign-off -> learned company_rules. Unattended by default.',
  },
  () => {
    const start = trigger.start('Start', {
      inputFormat: {
        spec_text: { type: 'string', value: 'Battery-powered 2-channel sEMG sensor board' },
        build_qty: { type: 'number', value: '10' },
        max_retries: { type: 'number', value: '3' },
        unattended: { type: 'boolean', value: 'true' },
        case_label: { type: 'string', value: 'A' },
        seed_regulator: 'string',
        min_stock: { type: 'number', value: '100' },
        final_review: { type: 'boolean', value: 'true' },
        run_id: 'string',
      },
    })
    const initRun = fn('Init Run', { code: codeFile('./functions/init-run.js') })
    start.to(initRun)
    const loadRules = table.queryRows('Load Rules', {
      tableId: table('company_rules'),
      filterInput: { all: [{ op: 'eq', field: 'active', value: true }] },
      limit: 100,
    })
    initRun.to(loadRules)
    const rulesSummary = fn('Rules Summary', { code: codeFile('./functions/rules-summary.js') })
    loadRules.to(rulesSummary)
    const logRules = table.insertRow('Log Rules', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'rules',
        status: 'passed',
        detail: t`${rulesSummary.result.detail}`,
      },
    })
    rulesSummary.to(logRules)
    const requirementsAgent = agent(
      'Requirements Agent',
      {
        messages: [
          {
            role: 'system',
            content:
              'You are a hardware requirements engineer. Turn a one-line product spec into concrete, checkable electrical requirements. Use typical real-world values (e.g. a single-cell Li-ion/LiPo battery is 3.4 V usable minimum to 4.2 V max) and list assumptions in constraints. Respect the company rules given.',
          },
          {
            role: 'user',
            content: t`Spec: ${start.spec_text}
Build quantity: ${start.build_qty}
Active company rules: ${rulesSummary.result.detail}`,
          },
        ],
        model: 'claude-opus-5-5',
        responseFormat: {
          name: 'requirements',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              power_source: { type: 'string' },
              vin_min_v: { type: 'number' },
              vin_max_v: { type: 'number' },
              rail_v: { type: 'number' },
              rail_max_ma: { type: 'number' },
              channels: { type: 'number' },
              interfaces: { type: 'array', items: { type: 'string' } },
              constraints: { type: 'array', items: { type: 'string' } },
            },
            required: [
              'power_source',
              'vin_min_v',
              'vin_max_v',
              'rail_v',
              'rail_max_ma',
              'channels',
              'interfaces',
              'constraints',
            ],
            additionalProperties: false,
          },
        },
      },
      { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } }
    )
    logRules.to(requirementsAgent)
    const reqPack = fn('Req Pack', { code: codeFile('./functions/req-pack.js') })
    requirementsAgent.to(reqPack)
    const logRequirements = table.insertRow('Log Requirements', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'requirements',
        status: 'passed',
        detail: t`${requirementsAgent.power_source}: ${requirementsAgent.vin_min_v}-${requirementsAgent.vin_max_v} V in, ${requirementsAgent.rail_v} V rail @ ${requirementsAgent.rail_max_ma} mA, ${requirementsAgent.channels} ch`,
      },
    })
    reqPack.to(logRequirements)
    const architectureAgent = agent(
      'Architecture Agent',
      {
        messages: [
          {
            role: 'system',
            content:
              'You are a hardware architect. Given requirements JSON, propose a block diagram of 4-7 blocks (always include one power regulation block with id "power"). Name the power topology you assume (e.g. "LDO" or "buck-boost"). Respect company rules.',
          },
          {
            role: 'user',
            content: t`Requirements: ${reqPack.result.json}
Active company rules: ${rulesSummary.result.detail}`,
          },
        ],
        model: 'claude-opus-5-5',
        responseFormat: {
          name: 'architecture',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              blocks: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    function: { type: 'string' },
                    key_spec: { type: 'string' },
                  },
                  required: ['id', 'function', 'key_spec'],
                  additionalProperties: false,
                },
              },
              connections: { type: 'array', items: { type: 'string' } },
              power_topology: { type: 'string' },
              rationale: { type: 'string' },
            },
            required: ['blocks', 'connections', 'power_topology', 'rationale'],
            additionalProperties: false,
          },
        },
      },
      { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } }
    )
    logRequirements.to(architectureAgent)
    const archPack = fn('Arch Pack', { code: codeFile('./functions/arch-pack.js') })
    architectureAgent.to(archPack)
    const logArchitecture = table.insertRow('Log Architecture', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'architecture',
        status: 'passed',
        detail: t`power: ${architectureAgent.power_topology}; ${architectureAgent.rationale}`,
      },
    })
    archPack.to(logArchitecture)
    const checkpoint1Gate = fn('Checkpoint 1 Gate', {
      code: codeFile('./functions/checkpoint1-gate.js'),
    })
    logArchitecture.to(checkpoint1Gate)
    const unattended1 = condition('Unattended CP1', {
      auto: js`${start.unattended} !== false`,
      else: true,
    })
    checkpoint1Gate.to(unattended1)
    const logCp1Auto = table.insertRow('Log CP1 Auto', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'checkpoint_1',
        status: t`${checkpoint1Gate.result.verdict}`,
        detail: t`${checkpoint1Gate.result.detail}`,
      },
    })
    unattended1.auto.to(logCp1Auto)
    const checkpoint1Architecture = human('Checkpoint 1 Architecture', {
      builderData: [
        { name: 'architecture', type: 'string', value: archPack.result.json },
        { name: 'rule_check', type: 'string', value: checkpoint1Gate.result.detail },
      ],
      inputFormat: { approved: { type: 'boolean', required: true }, comments: 'string' },
    })
    unattended1.else.to(checkpoint1Architecture)
    const cp1Merge = fn('CP1 Merge', { code: codeFile('./functions/cp1-merge.js') })
    logCp1Auto.to(cp1Merge)
    checkpoint1Architecture.to(cp1Merge)
    const partsAgent = agent(
      'Parts Agent',
      {
        messages: [
          {
            role: 'system',
            content:
              'You are a component engineer. Pick one real, orderable manufacturer part number (exact full MPN with package suffix, as sold at DigiKey) for every non-power block, with role "other". For the 3.3 V power block, do NOT pick a single part: return regulator_candidates, a ranked list of 4 MPNs from the catalog, ranked by lowest quiescent current first (battery life is the priority), skipping any topology a company rule forbids. Do not do the voltage math yourself; a code checker verifies each candidate against the datasheet. Regulator catalog (cached datasheet facts; choose ONLY from these MPNs for the 3.3 V rail): MCP1700T-3302E/TT (Microchip LDO, 250 mA, Iq 1.6 uA); TPS7A2033PDBVR (TI LDO, 300 mA, Iq 6.5 uA); AP2112K-3.3TRG1 (Diodes LDO, 600 mA, Iq 55 uA); TPS63802DLAR (TI buck-boost, 2 A, Iq 11 uA); TPS63020DSJR (TI buck-boost, 3 A, Iq 25 uA); TPS63001DRCR (TI buck-boost, 1.2 A, Iq 50 uA).',
          },
          {
            role: 'user',
            content: t`Requirements: ${reqPack.result.json}
Architecture: ${archPack.result.json}
Checkpoint-1 constraint: ${checkpoint1Gate.result.constraint}
Active company rules: ${rulesSummary.result.detail}`,
          },
        ],
        model: 'claude-opus-5-5',
        responseFormat: {
          name: 'parts',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              picks: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    block_id: { type: 'string' },
                    refdes: { type: 'string' },
                    mpn: { type: 'string' },
                    manufacturer: { type: 'string' },
                    qty_per_board: { type: 'number' },
                    role: { type: 'string' },
                    reason: { type: 'string' },
                  },
                  required: [
                    'block_id',
                    'refdes',
                    'mpn',
                    'manufacturer',
                    'qty_per_board',
                    'role',
                    'reason',
                  ],
                  additionalProperties: false,
                },
              },
              regulator_candidates: { type: 'array', items: { type: 'string' } },
            },
            required: ['picks', 'regulator_candidates'],
            additionalProperties: false,
          },
        },
      },
      { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } }
    )
    cp1Merge.to(partsAgent)
    const logParts = table.insertRow('Log Parts', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'part_selection',
        status: 'passed',
        detail: t`regulator candidates (ranked): ${partsAgent.regulator_candidates}`,
      },
    })
    partsAgent.to(logParts)
    const codeChecks = fn('Code Checks', { code: codeFile('./functions/code-checks.js') })
    logParts.to(codeChecks)
    const logChecks = table.insertRow('Log Checks', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'code_checks',
        status: t`${codeChecks.result.log_status}`,
        detail: t`${codeChecks.result.detail}`,
      },
    })
    codeChecks.to(logChecks)
    const checksPass = condition('Checks Pass', {
      pass: js`${codeChecks.result.pass} === true`,
      else: true,
    })
    logChecks.to(checksPass)
    const reviseAgent = agent('Revise Agent', {
      messages: [
        {
          role: 'system',
          content:
            'You are a component engineer revising a power design after a code checker rejected your regulator candidates. Read the failures (with datasheet numbers) and return a new ranked list of up to 4 catalog MPNs that fix the root cause (change topology if needed). Regulator catalog (cached datasheet facts; choose ONLY from these MPNs for the 3.3 V rail): MCP1700T-3302E/TT (Microchip LDO, 250 mA, Iq 1.6 uA); TPS7A2033PDBVR (TI LDO, 300 mA, Iq 6.5 uA); AP2112K-3.3TRG1 (Diodes LDO, 600 mA, Iq 55 uA); TPS63802DLAR (TI buck-boost, 2 A, Iq 11 uA); TPS63020DSJR (TI buck-boost, 3 A, Iq 25 uA); TPS63001DRCR (TI buck-boost, 1.2 A, Iq 50 uA).',
        },
        {
          role: 'user',
          content: t`Requirements: ${reqPack.result.json}
Checker failures:
${codeChecks.result.failure_text}`,
        },
      ],
      model: 'claude-opus-5-5',
      responseFormat: {
        name: 'revise',
        strict: true,
        schema: {
          type: 'object',
          properties: {
            regulator_candidates: { type: 'array', items: { type: 'string' } },
            reason: { type: 'string' },
          },
          required: ['regulator_candidates', 'reason'],
          additionalProperties: false,
        },
      },
    })
    checksPass.else.to(reviseAgent)
    const codeChecksRetry = fn('Code Checks Retry', {
      code: codeFile('./functions/code-checks-retry.js'),
    })
    reviseAgent.to(codeChecksRetry)
    const logChecksRetry = table.insertRow('Log Checks Retry', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'code_checks',
        status: t`${codeChecksRetry.result.log_status}`,
        detail: t`revise: ${codeChecksRetry.result.detail}`,
      },
    })
    codeChecksRetry.to(logChecksRetry)
    const buildBom = fn('Build BOM', { code: codeFile('./functions/build-bom.js') })
    checksPass.pass.to(buildBom)
    logChecksRetry.to(buildBom)
    const logDecision = table.insertRow('Log Decision', {
      tableId: table('decisions'),
      data: {
        decision_id: t`${initRun.result.run_id}-U_REG`,
        run_id: t`${initRun.result.run_id}`,
        stage: 'code_checks',
        block_id: 'power',
        refdes: 'U_REG',
        chosen_mpn: t`${buildBom.result.regulator}`,
        attempt: buildBom.result.attempt_count,
        check_results_json: buildBom.result.regulator_attempts,
        reason: t`${buildBom.result.detail}`,
        source: 'cached datasheet facts',
        reviewer_verdict: 'code',
        timestamp: t`${buildBom.result.timestamp}`,
      },
    })
    buildBom.to(logDecision)
    const logBom = table.insertRow('Log BOM', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'part_selection',
        status: t`${buildBom.result.log_status}`,
        detail: t`${buildBom.result.detail}`,
      },
    })
    logDecision.to(logBom)
    const reviewStage = fn('Review Stage', { code: codeFile('./functions/review-stage.js') })
    logBom.to(reviewStage)
    const logReview = table.insertRow('Log Review', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'review',
        status: t`${reviewStage.result.log_status}`,
        detail: t`${reviewStage.result.detail}`,
      },
    })
    reviewStage.to(logReview)
    const fixPrepare = fn('Fix Prepare', { code: codeFile('./functions/fix-prepare.js') })
    logReview.to(fixPrepare)
    const logFixStart = table.insertRow('Log Fix Start', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'fix_loop',
        status: 'running',
        detail: t`${fixPrepare.result.detail}`,
      },
    })
    fixPrepare.to(logFixStart)
    const eachRedLine = loop.forEach(
      'Each Red Line',
      { collection: fixPrepare.result.items },
      (p) => {
        const prep1 = fn('Prep 1', { code: codeFile('./functions/prep-1.js') })
        p.to(prep1)
        const pickPart1 = agent('Pick Part 1', {
          messages: [
            {
              role: 'system',
              content:
                'You are a senior hardware component engineer reviewing a production BOM. You only choose parts from the candidate list you are given. If none is a safe form-fit-function replacement, answer choice_mpn NONE with the reason.',
            },
            { role: 'user', content: prep1.result.prompt },
          ],
          model: 'claude-opus-5-5',
          responseFormat: {
            name: 'pick',
            strict: true,
            schema: {
              type: 'object',
              properties: {
                choice_mpn: { type: 'string' },
                reason: { type: 'string' },
                fit_risks: { type: 'array', items: { type: 'string' } },
              },
              required: ['choice_mpn', 'reason', 'fit_risks'],
              additionalProperties: false,
            },
          },
        })
        prep1.to(pickPart1)
        const try1 = fn('Try 1', { code: codeFile('./functions/try-1.js') })
        pickPart1.to(try1)
        const prep2 = fn('Prep 2', { code: codeFile('./functions/prep-2.js') })
        try1.to(prep2)
        const pickPart2 = agent('Pick Part 2', {
          messages: [
            {
              role: 'system',
              content:
                'You are a senior hardware component engineer reviewing a production BOM. You only choose parts from the candidate list you are given. If none is a safe form-fit-function replacement, answer choice_mpn NONE with the reason.',
            },
            { role: 'user', content: prep2.result.prompt },
          ],
          model: 'claude-opus-5-5',
          responseFormat: {
            name: 'pick',
            strict: true,
            schema: {
              type: 'object',
              properties: {
                choice_mpn: { type: 'string' },
                reason: { type: 'string' },
                fit_risks: { type: 'array', items: { type: 'string' } },
              },
              required: ['choice_mpn', 'reason', 'fit_risks'],
              additionalProperties: false,
            },
          },
        })
        prep2.to(pickPart2)
        const try2 = fn('Try 2', { code: codeFile('./functions/try-2.js') })
        pickPart2.to(try2)
        const prep3 = fn('Prep 3', { code: codeFile('./functions/prep-3.js') })
        try2.to(prep3)
        const pickPart3 = agent('Pick Part 3', {
          messages: [
            {
              role: 'system',
              content:
                'You are a senior hardware component engineer reviewing a production BOM. You only choose parts from the candidate list you are given. If none is a safe form-fit-function replacement, answer choice_mpn NONE with the reason.',
            },
            { role: 'user', content: prep3.result.prompt },
          ],
          model: 'claude-opus-5-5',
          responseFormat: {
            name: 'pick',
            strict: true,
            schema: {
              type: 'object',
              properties: {
                choice_mpn: { type: 'string' },
                reason: { type: 'string' },
                fit_risks: { type: 'array', items: { type: 'string' } },
              },
              required: ['choice_mpn', 'reason', 'fit_risks'],
              additionalProperties: false,
            },
          },
        })
        prep3.to(pickPart3)
        const try3 = fn('Try 3', { code: codeFile('./functions/try-3.js') })
        pickPart3.to(try3)
        const lineResult = fn('Line Result', { code: codeFile('./functions/line-result.js') })
        try3.to(lineResult)
        const logFix = table.insertRow('Log Fix', {
          tableId: table('stage_log'),
          data: {
            run_id: t`${initRun.result.run_id}`,
            stage: 'fix_loop',
            status: t`${lineResult.result.log_status}`,
            detail: t`${lineResult.result.detail}`,
          },
        })
        lineResult.to(logFix)
        const logFixDecision = table.insertRow('Log Fix Decision', {
          tableId: table('decisions'),
          data: {
            decision_id: t`${initRun.result.run_id}-fix-${lineResult.result.line}`,
            run_id: t`${initRun.result.run_id}`,
            stage: 'fix_loop',
            refdes: t`${lineResult.result.designators}`,
            chosen_mpn: t`${lineResult.result.new_mpn}`,
            attempt: lineResult.result.attempts_used,
            check_results_json: lineResult.result.attempts,
            reason: t`${lineResult.result.detail}`,
            source: 'digikey-live',
            reviewer_verdict: t`${lineResult.result.log_status}`,
            timestamp: t`${buildBom.result.timestamp}`,
          },
        })
        logFix.to(logFixDecision)
      }
    )
    logFixStart.to(eachRedLine)
    const fixFinalize = fn('Fix Finalize', { code: codeFile('./functions/fix-finalize.js') })
    eachRedLine.to(fixFinalize)
    const checkpoint2Swaps = fn('Checkpoint 2 Swaps', {
      code: codeFile('./functions/checkpoint2-swaps.js'),
    })
    fixFinalize.to(checkpoint2Swaps)
    const logCp2 = table.insertRow('Log CP2', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'checkpoint_2',
        status: t`${checkpoint2Swaps.result.status}`,
        detail: t`${checkpoint2Swaps.result.detail}`,
      },
    })
    checkpoint2Swaps.to(logCp2)
    const unattended2 = condition('Unattended CP2', {
      auto: js`${start.unattended} !== false`,
      else: true,
    })
    logCp2.to(unattended2)
    const checkpoint2Review = human('Checkpoint 2 Review', {
      builderData: [
        { name: 'proposed_swaps', type: 'string', value: checkpoint2Swaps.result.detail },
      ],
      inputFormat: { approved: { type: 'boolean', required: true }, comments: 'string' },
    })
    unattended2.else.to(checkpoint2Review)
    const unattended3 = condition('Unattended CP3', {
      auto: js`${start.unattended} !== false`,
      else: true,
    })
    unattended2.auto.to(unattended3)
    checkpoint2Review.to(unattended3)
    const checkpoint3Signoff = human('Checkpoint 3 Signoff', {
      builderData: [
        { name: 'final_bom_risk', type: 'string', value: checkpoint2Swaps.result.detail },
      ],
      inputFormat: { approved: { type: 'boolean', required: true }, comments: 'string' },
    })
    unattended3.else.to(checkpoint3Signoff)
    const signoffDecision = fn('Signoff Decision', {
      code: codeFile('./functions/signoff-decision.js'),
    })
    unattended3.auto.to(signoffDecision)
    checkpoint3Signoff.to(signoffDecision)
    const logSignoff = table.insertRow('Log Signoff', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'signoff',
        status: t`${signoffDecision.result.verdict}`,
        detail: t`${signoffDecision.result.detail}`,
      },
    })
    signoffDecision.to(logSignoff)
    const extractRules = fn('Extract Rules', { code: codeFile('./functions/extract-rules.js') })
    logSignoff.to(extractRules)
    const saveRules = loop.forEach(
      'Save Rules',
      { collection: extractRules.result.new_rules },
      (p) => {
        const ins = table.insertRow('Insert Rule', {
          tableId: table('company_rules'),
          data: {
            rule_id: t`${p.currentItem.rule_id}`,
            scope: t`${p.currentItem.scope}`,
            field: t`${p.currentItem.field}`,
            op: t`${p.currentItem.op}`,
            value: p.currentItem.value,
            level: t`${p.currentItem.level}`,
            reason: t`${p.currentItem.reason}`,
            source_checkpoint: t`${p.currentItem.source_checkpoint}`,
            source_review_id: t`${p.currentItem.source_review_id}`,
            active: p.currentItem.active,
            created_at: t`${p.currentItem.created_at}`,
          },
        })
        p.to(ins)
      }
    )
    extractRules.to(saveRules)
    const logRulesSaved = table.insertRow('Log Rules Saved', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'rules',
        status: 'passed',
        detail: t`${extractRules.result.detail}`,
      },
    })
    saveRules.to(logRulesSaved)
    const saveRun = table.insertRow('Save Run', {
      tableId: table('design_runs'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        case_label: start.case_label,
        spec_text: start.spec_text,
        requirements_json: reqPack.result.obj,
        architecture_json: archPack.result.obj,
        status: t`${signoffDecision.result.status}`,
        rules_version: t`${rulesSummary.result.detail}`,
        started_at: t`${initRun.result.started_at}`,
        finished_at: t`${signoffDecision.result.finished_at}`,
      },
    })
    logRulesSaved.to(saveRun)
    const done = response('Response', {
      body: {
        run_id: t`${initRun.result.run_id}`,
        signoff_status: t`${signoffDecision.result.status}`,
        bom_csv: t`${signoffDecision.result.bom_csv}`,
        risk_summary: signoffDecision.result.summary,
        still_red: signoffDecision.result.red,
        swaps: checkpoint2Swaps.result.decisions,
        regulator_attempts: buildBom.result.regulator_attempts,
        new_rules: extractRules.result.new_rules,
        rules_used: rulesSummary.result.rules,
      },
    })
    saveRun.to(done)
  }
)
