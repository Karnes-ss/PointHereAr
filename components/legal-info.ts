// Facts the agreement and privacy policy depend on. Fill these before going live; a value still in
// 【】 is shown on the page as a highlighted gap so it cannot be missed.
export const legal = {
  operator: '【运营方名称】',
  operatorAddress: '【运营方注册地址】',
  contactEmail: '【联系邮箱】',
  serverRegion: '【服务器所在国家或地区】',
  governingLaw: '【适用法律的国家或地区】',
  disputeVenue: '【有管辖权的法院所在地】',
  minimumAge: 16,
  logRetentionDays: '【访问日志保留天数】',
  effectiveDate: '【生效日期】',
}

export const isPlaceholder = (value: string | number) => typeof value === 'string' && value.startsWith('【')
