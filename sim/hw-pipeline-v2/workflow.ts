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
              "You are a hardware requirements engineer. The input is a deliberately lean one-line product spec. Turn it into complete, checkable electrical requirements: plain-code checks test every value you give (regulator dropout, rail current budget, battery life), so every field needs a value.\n\nFor each value use, in this order:\n1. what the spec says;\n2. what follows from the context: the kind of product, the company rules and learned guidance below, the build quantity;\n3. otherwise decide a typical, slightly conservative value yourself. Never leave a value out to avoid a check.\n\n- Single-cell Li-ion/LiPo: vin_min_v 3.4 (usable minimum), vin_max_v 4.2.\n- Battery-powered: battery_mah = cell capacity (from the spec, else the common cell for a product of this size; when unsure take the smaller common size). runtime_h = runtime target between charges or battery changes (from the spec, else what users of this product class expect); convert days, weeks or months to hours.\n- Not battery-powered: battery_mah 0 and runtime_h 0.\n- rail_max_ma: peak current of the main rail, including radio TX peaks.\n\nList every value that is not stated in the spec in assumptions: field, value, basis (\"context\" if it follows from the spec, rules or guidance; \"decided\" if you chose a typical value), and why in one sentence. Put other design constraints in constraints. Respect the company rules.",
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
              battery_mah: { type: 'number', description: 'Battery capacity in mAh; 0 if not battery-powered' },
              runtime_h: { type: 'number', description: 'Runtime target between charges/replacements in hours; 0 if not battery-powered' },
              assumptions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    field: { type: 'string' },
                    value: { type: 'string' },
                    basis: { type: 'string', enum: ['context', 'decided'] },
                    why: { type: 'string' },
                  },
                  required: ['field', 'value', 'basis', 'why'],
                  additionalProperties: false,
                },
              },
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
    // Electrical fix loop: code fixes first (rail moves, new rails, catalog regulators), then up to two
    // Claude patches (Revise Agent 1/2). Every change is re-checked by the same plain-code checks and
    // rolled back if it doesn't reduce the problem count. Source: src/electrical-fix.ts (npm run build:electrical-fix).
    const electricalAutoFix = fn('Electrical Auto Fix', { code: codeFile('./functions/electrical-autofix.js') })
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
    const reviseAgent1 = agent('Revise Agent 1', {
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
                  properties: { rail: { type: 'string' }, candidates: { type: 'array', items: { type: 'string' } } },
                  required: ['rail', 'candidates'],
                  additionalProperties: false,
                },
              },
              part_swaps: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { refdes: { type: 'string' }, mpn: { type: 'string' }, manufacturer: { type: 'string' }, reason: { type: 'string' } },
                  required: ['refdes', 'mpn', 'manufacturer', 'reason'],
                  additionalProperties: false,
                },
              },
              rail_moves: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { refdes: { type: 'string' }, rail: { type: 'string' }, reason: { type: 'string' } },
                  required: ['refdes', 'rail', 'reason'],
                  additionalProperties: false,
                },
              },
              add_rails: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { name: { type: 'string' }, v: { type: 'number' }, from: { type: 'string' }, max_ma: { type: 'number' }, reason: { type: 'string' } },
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
    }, { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } })
    electricalPass0.else.to(reviseAgent1)
    const electricalFix1 = fn('Electrical Fix 1', { code: codeFile('./functions/electrical-apply-1.js') })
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
    const reviseAgent2 = agent('Revise Agent 2', {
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
                  properties: { rail: { type: 'string' }, candidates: { type: 'array', items: { type: 'string' } } },
                  required: ['rail', 'candidates'],
                  additionalProperties: false,
                },
              },
              part_swaps: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { refdes: { type: 'string' }, mpn: { type: 'string' }, manufacturer: { type: 'string' }, reason: { type: 'string' } },
                  required: ['refdes', 'mpn', 'manufacturer', 'reason'],
                  additionalProperties: false,
                },
              },
              rail_moves: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { refdes: { type: 'string' }, rail: { type: 'string' }, reason: { type: 'string' } },
                  required: ['refdes', 'rail', 'reason'],
                  additionalProperties: false,
                },
              },
              add_rails: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { name: { type: 'string' }, v: { type: 'number' }, from: { type: 'string' }, max_ma: { type: 'number' }, reason: { type: 'string' } },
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
    }, { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } })
    electricalPass1.else.to(reviseAgent2)
    const electricalFix2 = fn('Electrical Fix 2', { code: codeFile('./functions/electrical-apply-2.js') })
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
        assumptions: reqPack.result.assumptions,
      },
    })
    saveRun.to(done)
  }
)
