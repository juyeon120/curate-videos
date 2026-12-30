// 평론가 종합 점수 (0~100). 관객 평점은 어디에도 들어가지 않는다.
//  - 이동진: 별 5개 만점 → ×20
//  - Metacritic 메타스코어: 그대로
//  - Rotten Tomatoes: 평론가 평균 평점(10점 만점)이 있으면 ×10.
//    긍정 비율(%)만 있으면 0.6×% + 20 으로 낮춰 쓴다. 긍정 비율은 평균 평점보다 후하게 나오기 때문이다.
//  - 애니메이션 평론 자료(ani): 애니메이션 시리즈에만 있다. 이미 100점 기준이다.
// 있는 점수만 가중 평균한다. 하나도 없으면 null.
//
// 근거 보정: 기준 점수(prior, 70)를 priorWeight 만큼 섞는다. 점수 출처가 하나뿐인 작품이
// 출처 셋이 모두 높은 작품보다 위에 오지 않게 하려는 것이다. 그래서 종합 점수는 원래 점수보다
// 70 쪽으로 눌려 나온다 (메타크리틱 90 + 로튼토마토 8.5 → 약 81). 통과 기준 minScore 는 이 눌린 점수에 건다.
// "무조건 봐야 할 작품" 기준. 이동진 평가가 있으면 그것이 먼저다.
//  - 이동진 만점: 항상
//  - 이동진 별 4개 반: 해외 평론가 점수가 없거나, 메타크리틱 70 이상 (메타크리틱이 없으면 로튼토마토 80% 이상)
//  - 이동진 별 4개: 메타크리틱 88 이상
//  - 이동진 별 3개 반 이하: 제외
//  - 이동진 평가 없음(시리즈 포함): 메타크리틱 88 이상이면서 로튼토마토 90% 이상
//  - 애니메이션 시리즈: 애니메이션 평론 자료의 환산값이 minAnime 이상 (대상 수상작이나, 여러 곳에서 함께 꼽힌 작품)
export function isMustWatch(c, m) {
  if (c.ani != null && m.minAnime != null && c.ani >= m.minAnime) return true;
  if (c.ldj != null) {
    if (c.ldj >= 5) return true;
    if (c.ldj >= 4.5) return c.mc != null ? c.mc >= m.ldjHighMinMc : c.rt != null ? c.rt >= m.ldjHighMinRt : true;
    if (c.ldj >= 4) return c.mc != null && c.mc >= m.minMc;
    return false;
  }
  return c.mc != null && c.mc >= m.minMc && c.rt != null && c.rt >= m.minRt;
}

export function criticScore(c, weights, prior = 70, priorWeight = 0) {
  const parts = [];
  if (c.ldj != null) parts.push([c.ldj * 20, weights.leeDongjin]);
  if (c.mc != null) parts.push([c.mc, weights.metacritic]);
  if (c.rtAvg != null) parts.push([c.rtAvg * 10, weights.rottenTomatoes]);
  else if (c.rt != null) parts.push([0.6 * c.rt + 20, weights.rottenTomatoes]);
  // 애니메이션 시리즈의 심사위원 상·평론 매체 베스트 목록을 100점으로 바꾼 값 (scripts/build-anime.mjs)
  if (c.ani != null) parts.push([c.ani, weights.animeCritic]);
  if (!parts.length) return null;
  parts.push([prior, priorWeight]);
  const w = parts.reduce((a, [, x]) => a + x, 0);
  return parts.reduce((a, [v, x]) => a + v * x, 0) / w;
}
