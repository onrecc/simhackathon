// One place for the final answer: Maya's re-signed decision if the run paused for her, else the unattended sign-off.
const m = $ref.mayaapply && $ref.mayaapply.result;
const d = m || $ref.signoffdecision.result;
return Object.assign({}, d, { maya_reviewed: !!m, bom_csv: d.bom_csv });
