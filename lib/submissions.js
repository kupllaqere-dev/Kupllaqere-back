// Submission rows as the creator portal and admin panel see them.

function serializeSubmission(sub) {
  const legacyThumb = sub.variants?.[0]?.thumbnailUrl || null;
  return {
    id:           sub.id,
    name:         sub.name,
    category:     sub.category,
    subcategory:  sub.subcategory,
    gender:       sub.gender,
    status:       sub.status,
    adminNote:    sub.admin_note,
    createdAt:    sub.created_at,
    isSet:        !!sub.is_set,
    setCode:      sub.set_code,
    setPosition:  sub.set_position,
    format:       sub.format || "spritesheet",
    variants:     sub.variants || [],
    parts:        (sub.parts || []).map(({ view, part, fileName, url }) => ({ view: view || "side", part, fileName, url })),
    atlasStatus:  sub.atlas_status || null,
    atlasError:   sub.atlas_error || null,
    atlasUrl:     sub.atlas_url || null,
    atlasJsonUrl: sub.atlas_json_url || null,
    atlasSize:    sub.atlas_size || null,
    thumbnailUrl: sub.thumbnail_url || legacyThumb,
    uploadedBy:   sub.profiles || undefined,
  };
}

/** Folds set members into one entry per set, keeping list order by first appearance. */
function groupSubmissions(rows) {
  const subs    = (rows || []).map(serializeSubmission);
  const seen    = new Set();
  const grouped = [];
  for (const sub of subs) {
    if (!sub.isSet) { grouped.push(sub); continue; }
    if (seen.has(sub.setCode)) continue;
    seen.add(sub.setCode);
    const items = subs
      .filter((s) => s.setCode === sub.setCode)
      .sort((a, b) => (a.setPosition ?? 0) - (b.setPosition ?? 0));
    grouped.push({
      isSet:      true,
      setCode:    sub.setCode,
      status:     setStatus(items),
      adminNote:  sub.adminNote,
      createdAt:  sub.createdAt,
      uploadedBy: sub.uploadedBy,
      items,
    });
  }
  return grouped;
}

// A set is decided together, but a member can drift (e.g. edited after a
// decline), so report the "least done" state.
function setStatus(items) {
  const statuses = new Set(items.map((i) => i.status));
  if (statuses.has("pending")) return "pending";
  if (statuses.has("declined")) return "declined";
  return "approved";
}

module.exports = { serializeSubmission, groupSubmissions };
