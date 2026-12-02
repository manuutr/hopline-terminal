// Both electron-builder and the main process use this build-time destination.
module.exports = function releaseFeed(env = process.env) {
  const owner = env.NETAIRA_RELEASES_OWNER?.trim() || 'manuutr'
  const repo = env.NETAIRA_RELEASES_REPO?.trim() || 'netaira'
  if (!/^[a-z0-9-]+$/i.test(owner) || !/^[a-z0-9_.-]+$/i.test(repo) || /^\.{1,2}$/.test(repo)) {
    throw new Error('NETAIRA_RELEASES_OWNER and NETAIRA_RELEASES_REPO must be GitHub names.')
  }
  return { provider: 'github', owner, repo, releaseType: 'draft' }
}
