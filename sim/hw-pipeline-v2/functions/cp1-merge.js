const s = $ref.checkpoint1architecture && $ref.checkpoint1architecture.submission;
if (!s) return { verdict: $ref.checkpoint1gate.result.verdict, comments: "" };
return { verdict: s.approved ? "approved" : "pushed_back", comments: s.comments || "" };
