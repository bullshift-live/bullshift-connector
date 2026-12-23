export function documentGrant(alias: "k" | "source") {
  return `(${alias}.kind='document' AND (
    ${alias}.origin_key LIKE 'upload:%'
    OR (${alias}.origin_key LIKE 'gmail:%' AND EXISTS (SELECT FROM "GmailMailbox" b
      WHERE b.id=${alias}.gmail_mailbox_id AND b."userId"=${alias}.user_id AND NOT b.revoked AND b."knowledgeEnabled"))
    OR (${alias}.origin_key LIKE 'notion:%' AND EXISTS (SELECT FROM notion_connections n
      WHERE n.user_id=${alias}.user_id AND n.workspace_id::text=split_part(${alias}.origin_key,':',2)))
    OR (${alias}.origin_key LIKE 'drive:%' AND EXISTS (SELECT FROM vm_drive_grants g
      WHERE g.user_id=${alias}.user_id AND g.google_sub=split_part(${alias}.origin_key,':',2)))
  ))`;
}
