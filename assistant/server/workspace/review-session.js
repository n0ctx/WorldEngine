// 一次运行里「正在搭哪个世界、按哪份总案检查」的状态。

/** 总案先于世界到达；要搭的是新世界时整份换掉，否则只改写到的几项。 */
export function setDesign(session, design, forNewWorld) {
  session.design = forNewWorld ? { ...design } : { ...session.design, ...design };
  if (forNewWorld) session.designWorldId = null;
}

/** 换了一个世界：上一个世界的总案和通读记录都不再适用。 */
export function beginReview(session, worldId) {
  if (session.reviewWorldId && session.reviewWorldId !== worldId) session.finalReadingAsked = false;
  if (session.designWorldId && session.designWorldId !== worldId) session.design = undefined;
  session.designWorldId = worldId;
  session.reviewWorldId = worldId;
}
