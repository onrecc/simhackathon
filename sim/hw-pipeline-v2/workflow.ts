// @sim-sdk 1
import {
  agent,
  childWorkflow,
  codeFile,
  condition,
  fn,
  human,
  js,
  loop,
  response,
  runWorkflow,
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
        final_review: { type: 'boolean', value: 'false' },
        run_id: 'string',
      },
    })
    const initRun = fn('Init Run', { code: codeFile('./functions/init-run.js') })
    start.to(initRun)
    const digikeyKeyCheck = fn('DigiKey Key Check', {
      code: codeFile('./functions/digikey-key-check.js'),
    })
    initRun.to(digikeyKeyCheck)
    const feedbackPrepass = fn('Feedback Prepass', {
      code: codeFile('./functions/feedback-prepass.js'),
    })
    digikeyKeyCheck.to(feedbackPrepass)
    const feedbackRuleWriter = agent('Feedback Rule Writer', {
      messages: [
        {
          role: 'system',
          content: `You turn the lessons of one hardware design run into company rules that make the NEXT run avoid the same mistakes. Lessons come from failed code checks, rejected part swaps, parts still red at sign-off, and human reviewers (checkpoint comments and the feedback table). Human feedback outranks everything else: always turn a clear human correction into a rule.

Each rule is a predicate a part must satisfy; a part that fails it is flagged. Allowed (anything else is discarded):
- manufacturer neq "Name" / not_in ["Name", ...]: ban a vendor. Use the manufacturer name as DigiKey shows it (e.g. "Texas Instruments", "Raytac"); a short name is safer than a long legal name.
- mpn neq "MPN" / not_in [...]: ban specific part numbers.
- lifecycle in ["active", ...] / not_in [...]: values from active, nrnd, obsolete, last_time_buy, discontinued, unknown.
- ncnr neq true: ban non-cancellable, non-returnable parts.
- topology neq "LDO" | "buck" | "boost" | "buck-boost": ban a power topology (checked by the electrical code checks and the architecture gate).
- guidance neq "<one sentence of advice>": a lesson that cannot be checked on a part (stock levels, lead times, package or footprint preferences, design advice). It is shown to the requirements, architecture and parts agents but never flags a part.

Rules:
- value_json is the value as JSON: "\\"LDO\\"", "[\\"Raytac\\"]", "true".
- Every rule must cite at least one lesson id (E1, E2, ...) in evidence.
- Generalize: one part being out of stock this week is not a reason to ban its manufacturer; a reviewer saying "we don't use X" is.
- Do not repeat a rule that is already active. Prefer fewer, sharper rules: at most 5. Return an empty list when nothing generalizes.
- level: red for hard constraints, yellow for preferences.`,
        },
        { role: 'user', content: feedbackPrepass.result.prompt },
      ],
      model: 'claude-opus-5-5',
      responseFormat: {
        name: 'learned_rules',
        schema: {
          additionalProperties: false,
          properties: {
            rules: {
              items: {
                additionalProperties: false,
                properties: {
                  evidence: { items: { type: 'string' }, type: 'array' },
                  field: {
                    enum: ['manufacturer', 'mpn', 'lifecycle', 'ncnr', 'topology', 'guidance'],
                    type: 'string',
                  },
                  level: { enum: ['red', 'yellow'], type: 'string' },
                  op: { enum: ['neq', 'not_in', 'in'], type: 'string' },
                  reason: { type: 'string' },
                  value_json: { type: 'string' },
                },
                required: ['field', 'op', 'value_json', 'level', 'reason', 'evidence'],
                type: 'object',
              },
              type: 'array',
            },
          },
          required: ['rules'],
          type: 'object',
        },
        strict: true,
      },
    })
    feedbackPrepass.to(feedbackRuleWriter)
    const feedbackRules = fn('Feedback Rules', { code: codeFile('./functions/feedback-rules.js') })
    feedbackRuleWriter.to(feedbackRules)
    const loadRules = table.queryRows('Load Rules', {
      tableId: table('company_rules'),
      filterInput: { all: [{ op: 'eq', field: 'active', value: true }] },
      limit: 100,
    })
    feedbackRules.to(loadRules)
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
            content: `You are a hardware requirements engineer. The input is a deliberately lean one-line product spec. Turn it into complete, checkable electrical requirements: plain-code checks test every value you give (regulator dropout, rail current budget, battery life), so every field needs a value.

For each value use, in this order:
1. what the spec says;
2. what follows from the context: the kind of product, the company rules and learned guidance below, the build quantity;
3. otherwise decide a typical, slightly conservative value yourself. Never leave a value out to avoid a check.

- Single-cell Li-ion/LiPo: vin_min_v 3.4 (usable minimum), vin_max_v 4.2.
- Battery-powered: battery_mah = cell capacity (from the spec, else the common cell for a product of this size; when unsure take the smaller common size). runtime_h = runtime target between charges or battery changes (from the spec, else what users of this product class expect); convert days, weeks or months to hours.
- Not battery-powered: battery_mah 0 and runtime_h 0.
- rail_max_ma: peak current of the main rail, including radio TX peaks.

List every value that is not stated in the spec in assumptions: field, value, basis ("context" if it follows from the spec, rules or guidance; "decided" if you chose a typical value), and why in one sentence. Put other design constraints in constraints. Respect the company rules.`,
          },
          {
            role: 'user',
            content: t`Spec: ${start.spec_text}
Build quantity: ${start.build_qty} boards (minimum stock per part: ${start.min_stock})
Active company rules and learned guidance: ${rulesSummary.result.detail}`,
          },
        ],
        model: 'claude-opus-5-5',
        responseFormat: {
          name: 'requirements',
          schema: {
            additionalProperties: false,
            properties: {
              assumptions: {
                items: {
                  additionalProperties: false,
                  properties: {
                    basis: { enum: ['context', 'decided'], type: 'string' },
                    field: { type: 'string' },
                    value: { type: 'string' },
                    why: { type: 'string' },
                  },
                  required: ['field', 'value', 'basis', 'why'],
                  type: 'object',
                },
                type: 'array',
              },
              battery_mah: {
                description: 'Battery capacity in mAh; 0 if not battery-powered',
                type: 'number',
              },
              channels: { type: 'number' },
              constraints: { items: { type: 'string' }, type: 'array' },
              interfaces: { items: { type: 'string' }, type: 'array' },
              power_source: { type: 'string' },
              rail_max_ma: { type: 'number' },
              rail_v: { type: 'number' },
              runtime_h: {
                description:
                  'Runtime target between charges/replacements in hours; 0 if not battery-powered',
                type: 'number',
              },
              vin_max_v: { type: 'number' },
              vin_min_v: { type: 'number' },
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
              'battery_mah',
              'runtime_h',
              'assumptions',
            ],
            type: 'object',
          },
          strict: true,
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
    // Electrical fix loop: code fixes first (rail moves, new rails, catalog regulators), then up to two
    // Claude patches (Revise Agent 1/2). Every change is re-checked by the same plain-code checks and
    // rolled back if it doesn't reduce the problem count. Source: src/electrical-fix.ts (npm run build:electrical-fix).
    const electricalAutoFix = fn('Electrical Auto Fix', {
      code: codeFile('./functions/electrical-auto-fix.js'),
    })
    logChecks.to(electricalAutoFix)
    const logAutoFix = table.insertRow('Log Auto Fix', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'electrical_fix',
        status: t`${electricalAutoFix.result.log_status}`,
        detail: t`${electricalAutoFix.result.detail}`,
      },
    })
    electricalAutoFix.to(logAutoFix)
    const electricalPass0 = condition('Electrical Pass', {
      pass: js`${electricalAutoFix.result.pass} === true`,
      else: true,
    })
    logAutoFix.to(electricalPass0)
    const reviseAgent1 = agent(
      'Revise Agent 1',
      {
        messages: [
          {
            role: 'system',
            content:
              'You are a senior hardware engineer fixing a power design after a plain-code electrical checker rejected it. The checker already applied the obvious code fixes (moving parts to a rail inside their supply range, adding a standard rail, picking catalog regulators) and re-checked; what is left needs your judgement. Return a minimal patch: rail_regulators (ranked MPNs per rail), part_swaps (refdes -> exact orderable DigiKey MPN that keeps the function, e.g. a higher-voltage capacitor in the same package, a 3.3 V-capable variant of a 5 V-only IC, a lower-current part), rail_moves (refdes -> an existing rail or input name), add_rails (name, v, from = input or rail feeding it, max_ma). Use empty arrays for what you do not change. Every change is re-checked by the same code; a swap to a part with no DigiKey record is refused, and a patch that does not reduce the problem count is rolled back. Never change the requirements. Regulator catalog (datasheet facts; you may also propose any real DigiKey MPN): MCP1700T-3302E/TT (LDO, in ?-6 V, out 3.3 V, 250 mA, Iq 1.6 uA); MCP1700T-1802E/TT (LDO, in 2.3-6 V, out 1.8 V, 200 mA, Iq 4 uA); TPS7A2033PDBVR (LDO, in ?-6 V, out 3.3 V, 300 mA, Iq 6.5 uA); TPS7A2018PDBVR (LDO, in ?-6 V, out 1.8 V, 300 mA, Iq 15 uA); AP2112K-3.3TRG1 (LDO, in ?-6 V, out 3.3 V, 600 mA, Iq 55 uA); AP2112K-1.8TRG1 (LDO, in ?-6 V, out 1.8 V, 600 mA, Iq 80 uA); LM1117IMPX-5.0/NOPB (LDO, in ?-15 V, out 5 V, 800 mA, Iq 5000 uA); TPS7A1601DGNR (LDO, in 3-60 V, out 1.2-18.5 V, 100 mA, Iq 15 uA); TPS62840DLCR (buck, in 1.8-6.5 V, out 1.8-3.3 V, 750 mA, Iq 0.06 uA); TPS62933DRLR (buck, in 3.8-30 V, out 0.8-22 V, 3000 mA); AP63203WU-7 (buck, in 3.8-32 V, out 3.3 V, 2000 mA); AP63205WU-7 (buck, in 3.8-32 V, out 5 V, 2000 mA); LM5164DDAR (buck, in 6-100 V, out 1.2-100 V, 1000 mA); TPS61023DRLR (boost, in 0.5-5.5 V, out 2.2-5.5 V, 3000 mA); TPS61088RHLR (boost, in 2.7-12 V, out 4.5-12.6 V, 10000 mA); TPS63802DLAR (buck-boost, in 1.3-5.5 V, out 1.8-5.2 V, 2000 mA, Iq 11 uA); TPS63020DSJR (buck-boost, in 1.8-5.5 V, out 1.2-5.5 V, 3000 mA, Iq 25 uA); TPS63001DRCR (buck-boost, in 1.8-5.5 V, out 3.3 V, 1200 mA, Iq 50 uA); TPS63070RNMR (buck-boost, in 2-16 V, out 2.5-9 V, 2000 mA)',
          },
          {
            role: 'user',
            content: t`Requirements: ${reqPack.result.json}
${electricalAutoFix.result.revise_brief}`,
          },
        ],
        model: 'claude-opus-5-5',
        responseFormat: {
          name: 'electrical_patch',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              rail_regulators: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    rail: { type: 'string' },
                    candidates: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['rail', 'candidates'],
                  additionalProperties: false,
                },
              },
              part_swaps: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    refdes: { type: 'string' },
                    mpn: { type: 'string' },
                    manufacturer: { type: 'string' },
                    reason: { type: 'string' },
                  },
                  required: ['refdes', 'mpn', 'manufacturer', 'reason'],
                  additionalProperties: false,
                },
              },
              rail_moves: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    refdes: { type: 'string' },
                    rail: { type: 'string' },
                    reason: { type: 'string' },
                  },
                  required: ['refdes', 'rail', 'reason'],
                  additionalProperties: false,
                },
              },
              add_rails: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    v: { type: 'number' },
                    from: { type: 'string' },
                    max_ma: { type: 'number' },
                    reason: { type: 'string' },
                  },
                  required: ['name', 'v', 'from', 'max_ma', 'reason'],
                  additionalProperties: false,
                },
              },
              reason: { type: 'string' },
            },
            required: ['rail_regulators', 'part_swaps', 'rail_moves', 'add_rails', 'reason'],
            additionalProperties: false,
          },
        },
      },
      { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } }
    )
    electricalPass0.else.to(reviseAgent1)
    const electricalFix1 = fn('Electrical Fix 1', {
      code: codeFile('./functions/electrical-fix1.js'),
    })
    reviseAgent1.to(electricalFix1)
    const logFix1 = table.insertRow('Log Electrical Fix 1', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'electrical_fix',
        status: t`${electricalFix1.result.log_status}`,
        detail: t`${electricalFix1.result.detail}`,
      },
    })
    electricalFix1.to(logFix1)
    const electricalPass1 = condition('Electrical Pass 1', {
      pass: js`${electricalFix1.result.pass} === true`,
      else: true,
    })
    logFix1.to(electricalPass1)
    const reviseAgent2 = agent(
      'Revise Agent 2',
      {
        messages: [
          {
            role: 'system',
            content:
              'You are a senior hardware engineer fixing a power design after a plain-code electrical checker rejected it. The checker already applied the obvious code fixes (moving parts to a rail inside their supply range, adding a standard rail, picking catalog regulators) and re-checked; what is left needs your judgement. Return a minimal patch: rail_regulators (ranked MPNs per rail), part_swaps (refdes -> exact orderable DigiKey MPN that keeps the function, e.g. a higher-voltage capacitor in the same package, a 3.3 V-capable variant of a 5 V-only IC, a lower-current part), rail_moves (refdes -> an existing rail or input name), add_rails (name, v, from = input or rail feeding it, max_ma). Use empty arrays for what you do not change. Every change is re-checked by the same code; a swap to a part with no DigiKey record is refused, and a patch that does not reduce the problem count is rolled back. Never change the requirements. Regulator catalog (datasheet facts; you may also propose any real DigiKey MPN): MCP1700T-3302E/TT (LDO, in ?-6 V, out 3.3 V, 250 mA, Iq 1.6 uA); MCP1700T-1802E/TT (LDO, in 2.3-6 V, out 1.8 V, 200 mA, Iq 4 uA); TPS7A2033PDBVR (LDO, in ?-6 V, out 3.3 V, 300 mA, Iq 6.5 uA); TPS7A2018PDBVR (LDO, in ?-6 V, out 1.8 V, 300 mA, Iq 15 uA); AP2112K-3.3TRG1 (LDO, in ?-6 V, out 3.3 V, 600 mA, Iq 55 uA); AP2112K-1.8TRG1 (LDO, in ?-6 V, out 1.8 V, 600 mA, Iq 80 uA); LM1117IMPX-5.0/NOPB (LDO, in ?-15 V, out 5 V, 800 mA, Iq 5000 uA); TPS7A1601DGNR (LDO, in 3-60 V, out 1.2-18.5 V, 100 mA, Iq 15 uA); TPS62840DLCR (buck, in 1.8-6.5 V, out 1.8-3.3 V, 750 mA, Iq 0.06 uA); TPS62933DRLR (buck, in 3.8-30 V, out 0.8-22 V, 3000 mA); AP63203WU-7 (buck, in 3.8-32 V, out 3.3 V, 2000 mA); AP63205WU-7 (buck, in 3.8-32 V, out 5 V, 2000 mA); LM5164DDAR (buck, in 6-100 V, out 1.2-100 V, 1000 mA); TPS61023DRLR (boost, in 0.5-5.5 V, out 2.2-5.5 V, 3000 mA); TPS61088RHLR (boost, in 2.7-12 V, out 4.5-12.6 V, 10000 mA); TPS63802DLAR (buck-boost, in 1.3-5.5 V, out 1.8-5.2 V, 2000 mA, Iq 11 uA); TPS63020DSJR (buck-boost, in 1.8-5.5 V, out 1.2-5.5 V, 3000 mA, Iq 25 uA); TPS63001DRCR (buck-boost, in 1.8-5.5 V, out 3.3 V, 1200 mA, Iq 50 uA); TPS63070RNMR (buck-boost, in 2-16 V, out 2.5-9 V, 2000 mA)',
          },
          {
            role: 'user',
            content: t`Requirements: ${reqPack.result.json}
${electricalFix1.result.revise_brief}`,
          },
        ],
        model: 'claude-opus-5-5',
        responseFormat: {
          name: 'electrical_patch',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              rail_regulators: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    rail: { type: 'string' },
                    candidates: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['rail', 'candidates'],
                  additionalProperties: false,
                },
              },
              part_swaps: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    refdes: { type: 'string' },
                    mpn: { type: 'string' },
                    manufacturer: { type: 'string' },
                    reason: { type: 'string' },
                  },
                  required: ['refdes', 'mpn', 'manufacturer', 'reason'],
                  additionalProperties: false,
                },
              },
              rail_moves: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    refdes: { type: 'string' },
                    rail: { type: 'string' },
                    reason: { type: 'string' },
                  },
                  required: ['refdes', 'rail', 'reason'],
                  additionalProperties: false,
                },
              },
              add_rails: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    v: { type: 'number' },
                    from: { type: 'string' },
                    max_ma: { type: 'number' },
                    reason: { type: 'string' },
                  },
                  required: ['name', 'v', 'from', 'max_ma', 'reason'],
                  additionalProperties: false,
                },
              },
              reason: { type: 'string' },
            },
            required: ['rail_regulators', 'part_swaps', 'rail_moves', 'add_rails', 'reason'],
            additionalProperties: false,
          },
        },
      },
      { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } }
    )
    electricalPass1.else.to(reviseAgent2)
    const electricalFix2 = fn('Electrical Fix 2', {
      code: codeFile('./functions/electrical-fix2.js'),
    })
    reviseAgent2.to(electricalFix2)
    const logFix2 = table.insertRow('Log Electrical Fix 2', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'electrical_fix',
        status: t`${electricalFix2.result.log_status}`,
        detail: t`${electricalFix2.result.detail}`,
      },
    })
    electricalFix2.to(logFix2)
    const buildBom = fn('Build BOM', { code: codeFile('./functions/build-bom.js') })
    electricalPass0.pass.to(buildBom)
    electricalPass1.pass.to(buildBom)
    logFix2.to(buildBom)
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
    // ---- Thermal check (Suraj's "Power Budget Check" workflow): regulator junction temperature vs its limit
    const thermalPrep = fn('Thermal Prep', { code: codeFile('./functions/thermal-prep.js') })
    logBom.to(thermalPrep)
    // Suraj's "Interface & Traceability Check" runs first (I2C pull-ups, traceability); its failures also feed Signoff Decision
    const interfaceTraceCheck = runWorkflow('Interface Traceability Check', {
      workflowId: childWorkflow('interface-traceability-check'),
      inputMapping: {
        run_id: thermalPrep.result.run_id,
        bom_lines: thermalPrep.result.bom_lines,
        spec_text: thermalPrep.result.spec_text,
        architecture: thermalPrep.result.architecture,
        requirements: thermalPrep.result.requirements,
      },
    })
    thermalPrep.to(interfaceTraceCheck)
    const interfaceSkipped = fn('Interface Skipped', {
      code: codeFile('./functions/interface-skipped.js'),
    })
    interfaceTraceCheck.onError(interfaceSkipped)
    const powerBudgetCheck = runWorkflow('Power Budget Check', {
      workflowId: childWorkflow('power-budget-check'),
      inputMapping: {
        run_id: thermalPrep.result.run_id,
        bom_lines: thermalPrep.result.bom_lines,
        spec_text: thermalPrep.result.spec_text,
        requirements: thermalPrep.result.requirements,
        regulator_mpn: thermalPrep.result.regulator_mpn,
      },
    })
    interfaceTraceCheck.to(powerBudgetCheck)
    interfaceSkipped.to(powerBudgetCheck)
    const thermalSkipped = fn('Thermal Skipped', {
      code: codeFile('./functions/thermal-skipped.js'),
    })
    powerBudgetCheck.onError(thermalSkipped)
    const thermalResult = fn('Thermal Result', { code: codeFile('./functions/thermal-result.js') })
    powerBudgetCheck.to(thermalResult)
    thermalSkipped.to(thermalResult)
    const logThermal = table.insertRow('Log Thermal', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'thermal',
        status: t`${thermalResult.result.status}`,
        detail: t`${thermalResult.result.detail}`,
      },
    })
    thermalResult.to(logThermal)
    const reviewStage = fn('Review Stage', { code: codeFile('./functions/review-stage.js') })
    logThermal.to(reviewStage)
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
        const prep1 = fn('Prep 1', { code: codeFile('./functions/prep1.js') })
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
        const try1 = fn('Try 1', { code: codeFile('./functions/try1.js') })
        pickPart1.to(try1)
        const prep2 = fn('Prep 2', { code: codeFile('./functions/prep2.js') })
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
        const try2 = fn('Try 2', { code: codeFile('./functions/try2.js') })
        pickPart2.to(try2)
        const prep3 = fn('Prep 3', { code: codeFile('./functions/prep3.js') })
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
        const try3 = fn('Try 3', { code: codeFile('./functions/try3.js') })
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
    // ---- Maya's review: if red parts remain, pause for her feedback instead of ending (final_review=false keeps the old ending)
    const needsMaya = condition('Needs Maya Review', {
      review: js`${signoffDecision.result.status} === "needs_review" && [${start.final_review}].some((v) => v === true || v === "true") && ${start.unattended} !== false`,
      else: true,
    })
    logSignoff.to(needsMaya)
    const mayaBrief = fn('Maya Brief', { code: codeFile('./functions/maya-brief.js') })
    needsMaya.review.to(mayaBrief)
    const logMayaWaiting = table.insertRow('Log Maya Waiting', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'maya_review',
        status: 'waiting',
        detail: t`${mayaBrief.result.detail}`,
      },
    })
    mayaBrief.to(logMayaWaiting)
    const mayaReview = human('Maya Review', {
      builderData: [
        { name: 'red_parts_for_you', type: 'string', value: mayaBrief.result.parts_text },
        {
          name: 'how_to_answer',
          type: 'string',
          value:
            'One line per part, plain English. Examples: "MDBT50Q-1MV2: we keep 50 on the shelf, accept for the pilot; on-shelf stock counts toward the 1,000 rule" / "LSM6DSOTR: try LSM6DSO32 or another 6-axis IMU in the same LGA-14 footprint; lead time over 16 wk is a no" / "drop the motion sensor for the pilot".',
        },
      ],
      inputFormat: { part_decisions: { type: 'string', required: true }, general_note: 'string' },
    })
    logMayaWaiting.to(mayaReview)
    const mayaPlan = agent(
      'Maya Plan',
      {
        messages: [
          {
            role: 'system',
            content:
              'You are a hardware design assistant. A human engineer (Maya) reviewed red BOM parts that the unattended pipeline could not fix and wrote plain-English decisions. Turn her words into ONE action per red part she mentions, using only these actions: accept_as_is (she accepts the part despite the red signal; give her reason), search_with_hint (she wants a replacement; put 1-3 DigiKey keyword searches in keywords and any exact part numbers she names in try_mpns; same_footprint=true if she says same footprint/package), drop_part (she wants the part removed from this build). For a red part she does not mention, do not invent an action. Then list new_rules ONLY for durable policies she states for future builds: kind "waive_stock" (she accepts specific parts despite the stock rule because she has stock on the shelf; list those MPNs in mpns), or kind "predicate" with field one of stock (op gte), manufacturer (op not_in), mpn (op not_in), lifecycle (op in), value_json as JSON text, level red or yellow, and a short reason in her words. Do NOT create rules about lead time (already built in). One-off decisions are not rules. Unused fields: empty array / empty string / false.',
          },
          {
            role: 'user',
            content: t`Red parts (JSON): ${mayaBrief.result.parts_json}
Maya's decisions: ${mayaReview.part_decisions}
General note: ${mayaReview.general_note}
Active company rules: ${rulesSummary.result.detail}`,
          },
        ],
        model: 'claude-opus-5-5',
        responseFormat: {
          name: 'maya_plan',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              actions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    mpn: { type: 'string' },
                    action: {
                      type: 'string',
                      enum: ['accept_as_is', 'search_with_hint', 'drop_part'],
                    },
                    reason: { type: 'string' },
                    keywords: { type: 'array', items: { type: 'string' } },
                    try_mpns: { type: 'array', items: { type: 'string' } },
                    same_footprint: { type: 'boolean' },
                  },
                  required: ['mpn', 'action', 'reason', 'keywords', 'try_mpns', 'same_footprint'],
                  additionalProperties: false,
                },
              },
              new_rules: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    kind: { type: 'string', enum: ['waive_stock', 'predicate'] },
                    mpns: { type: 'array', items: { type: 'string' } },
                    field: { type: 'string' },
                    op: { type: 'string' },
                    value_json: { type: 'string' },
                    level: { type: 'string' },
                    reason: { type: 'string' },
                  },
                  required: ['kind', 'mpns', 'field', 'op', 'value_json', 'level', 'reason'],
                  additionalProperties: false,
                },
              },
              summary: { type: 'string' },
            },
            required: ['actions', 'new_rules', 'summary'],
            additionalProperties: false,
          },
        },
      },
      { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } }
    )
    mayaReview.to(mayaPlan)
    const mayaPlanPack = fn('Maya Plan Pack', { code: codeFile('./functions/maya-plan-pack.js') })
    mayaPlan.to(mayaPlanPack)
    const logMayaReceived = table.insertRow('Log Maya Received', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'maya_review',
        status: 'received',
        detail: t`${mayaPlanPack.result.detail}`,
      },
    })
    mayaPlanPack.to(logMayaReceived)
    const eachHint = loop.forEach(
      'Each Hint',
      { collection: mayaPlanPack.result.hint_items },
      (p) => {
        const hintPrep = fn('Hint Prep', { code: codeFile('./functions/hint-prep.js') })
        p.to(hintPrep)
        const hintPick = agent('Hint Pick', {
          messages: [
            {
              role: 'system',
              content:
                'You are a senior hardware component engineer. A human engineer gave you a hint for replacing a red BOM part. You only choose parts from the candidate list you are given, and hard company rules always apply. If none is a safe replacement for her intent, answer choice_mpn NONE with the reason.',
            },
            { role: 'user', content: hintPrep.result.prompt },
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
        hintPrep.to(hintPick)
        const hintTry = fn('Hint Try', { code: codeFile('./functions/hint-try.js') })
        hintPick.to(hintTry)
        const hintResult = fn('Hint Result', { code: codeFile('./functions/hint-result.js') })
        hintTry.to(hintResult)
        const logHintFix = table.insertRow('Log Hint Fix', {
          tableId: table('stage_log'),
          data: {
            run_id: t`${initRun.result.run_id}`,
            stage: 'fix_loop',
            status: t`${hintResult.result.log_status}`,
            detail: t`Maya's hint: ${hintResult.result.detail}`,
          },
        })
        hintResult.to(logHintFix)
      }
    )
    logMayaReceived.to(eachHint)
    const mayaApply = fn('Maya Apply', { code: codeFile('./functions/maya-apply.js') })
    eachHint.to(mayaApply)
    const logMayaFinal = table.insertRow('Log Maya Final', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        stage: 'signoff',
        status: t`${mayaApply.result.status}`,
        detail: t`${mayaApply.result.detail}`,
      },
    })
    mayaApply.to(logMayaFinal)
    const finalDecision = fn('Final Decision', { code: codeFile('./functions/final-decision.js') })
    needsMaya.else.to(finalDecision)
    logMayaFinal.to(finalDecision)
    const loadFeedback = table.queryRows('Load Feedback', { tableId: table('feedback'), limit: 50 })
    finalDecision.to(loadFeedback)
    const collectLessons = fn('Collect Lessons', {
      code: codeFile('./functions/collect-lessons.js'),
    })
    loadFeedback.to(collectLessons)
    const ruleWriter = agent('Rule Writer', {
      messages: [
        {
          role: 'system',
          content: `You turn the lessons of one hardware design run into company rules that make the NEXT run avoid the same mistakes. Lessons come from failed code checks, rejected part swaps, parts still red at sign-off, and human reviewers (checkpoint comments and the feedback table). Human feedback outranks everything else: always turn a clear human correction into a rule.

Each rule is a predicate a part must satisfy; a part that fails it is flagged. Allowed (anything else is discarded):
- manufacturer neq "Name" / not_in ["Name", ...]: ban a vendor. Use the manufacturer name as DigiKey shows it (e.g. "Texas Instruments", "Raytac"); a short name is safer than a long legal name.
- mpn neq "MPN" / not_in [...]: ban specific part numbers.
- lifecycle in ["active", ...] / not_in [...]: values from active, nrnd, obsolete, last_time_buy, discontinued, unknown.
- ncnr neq true: ban non-cancellable, non-returnable parts.
- topology neq "LDO" | "buck" | "boost" | "buck-boost": ban a power topology (checked by the electrical code checks and the architecture gate).
- guidance neq "<one sentence of advice>": a lesson that cannot be checked on a part (stock levels, lead times, package or footprint preferences, design advice). It is shown to the requirements, architecture and parts agents but never flags a part.

Rules:
- value_json is the value as JSON: "\\"LDO\\"", "[\\"Raytac\\"]", "true".
- Every rule must cite at least one lesson id (E1, E2, ...) in evidence.
- Generalize: one part being out of stock this week is not a reason to ban its manufacturer; a reviewer saying "we don't use X" is.
- Do not repeat a rule that is already active. Prefer fewer, sharper rules: at most 5. Return an empty list when nothing generalizes.
- level: red for hard constraints, yellow for preferences.`,
        },
        { role: 'user', content: collectLessons.result.prompt },
      ],
      model: 'claude-opus-5-5',
      responseFormat: {
        name: 'learned_rules',
        schema: {
          additionalProperties: false,
          properties: {
            rules: {
              items: {
                additionalProperties: false,
                properties: {
                  evidence: { items: { type: 'string' }, type: 'array' },
                  field: {
                    enum: ['manufacturer', 'mpn', 'lifecycle', 'ncnr', 'topology', 'guidance'],
                    type: 'string',
                  },
                  level: { enum: ['red', 'yellow'], type: 'string' },
                  op: { enum: ['neq', 'not_in', 'in'], type: 'string' },
                  reason: { type: 'string' },
                  value_json: { type: 'string' },
                },
                required: ['field', 'op', 'value_json', 'level', 'reason', 'evidence'],
                type: 'object',
              },
              type: 'array',
            },
          },
          required: ['rules'],
          type: 'object',
        },
        strict: true,
      },
    })
    collectLessons.to(ruleWriter)
    const extractRules = fn('Extract Rules', { code: codeFile('./functions/extract-rules.js') })
    ruleWriter.to(extractRules)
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
    const markFeedback = fn('Mark Feedback', { code: codeFile('./functions/mark-feedback.js') })
    logRulesSaved.to(markFeedback)
    const saveRun = table.insertRow('Save Run', {
      tableId: table('design_runs'),
      data: {
        run_id: t`${initRun.result.run_id}`,
        case_label: start.case_label,
        spec_text: start.spec_text,
        requirements_json: reqPack.result.obj,
        architecture_json: archPack.result.obj,
        status: t`${finalDecision.result.status}`,
        rules_version: t`${rulesSummary.result.detail}`,
        started_at: t`${initRun.result.started_at}`,
        finished_at: t`${finalDecision.result.finished_at}`,
      },
    })
    markFeedback.to(saveRun)
    const done = response('Response', {
      body: {
        run_id: t`${initRun.result.run_id}`,
        signoff_status: t`${finalDecision.result.status}`,
        bom_csv: t`${finalDecision.result.bom_csv}`,
        risk_summary: finalDecision.result.summary,
        still_red: finalDecision.result.red,
        swaps: checkpoint2Swaps.result.decisions,
        regulator_attempts: buildBom.result.regulator_attempts,
        new_rules: extractRules.result.new_rules,
        rules_used: rulesSummary.result.rules,
        assumptions: reqPack.result.assumptions,
      },
    })
    saveRun.to(done)
  }
)
