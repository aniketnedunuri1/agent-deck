// Browser selections are expectations, never authority. Legacy rows and
// clients without a scope can only represent the original restricted mode.
export const restricted = Object.freeze({
  config:"isolated", files:"read", mcp:"restricted", servers:Object.freeze([]),
});

export function permissions(value=restricted) {
  const {config,files,mcp,servers} = value ?? {};
  if (!["personal","isolated"].includes(config) || !["read","write"].includes(files) ||
      !["inherit","restricted"].includes(mcp) || !Array.isArray(servers) ||
      servers.length > 16 || servers.some(s=>typeof s !== "string" || !s || s.length>200) ||
      new Set(servers).size !== servers.length || (mcp==="inherit") !== !!servers.length) {
    throw Error("Review Tools & Permissions and select approved MCP reads.");
  }
  return {config,files,mcp,servers:[...servers].sort()};
}

export function verifyPermissions(value, expected=restricted) {
  if (JSON.stringify(permissions(value)) !== JSON.stringify(permissions(expected))) {
    throw Error("Permissions changed or unavailable here. Review Tools & Permissions before sending.");
  }
}
