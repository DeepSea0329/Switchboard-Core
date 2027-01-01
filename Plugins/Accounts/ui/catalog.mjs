// Shared identifiers: cn and global retain compatibility with existing WorkBuddy vaults.
export const catalog = Object.freeze({
  cn:        {name:'WorkBuddy 国内版', family:'WorkBuddy', kind:'web'},
  global:    {name:'WorkBuddy 国际版', family:'WorkBuddy', kind:'web'},
  qodercn:   {name:'Qoder 国内版', family:'Qoder', kind:'web'},
  qodercom:  {name:'Qoder 国际版', family:'Qoder', kind:'web'},
  minimax:   {name:'MiniMax 国内版', family:'MiniMax', kind:'device'},
  traework:  {name:'TRAE 国内版', family:'TRAE', kind:'callback'},
  raccoon:   {name:'办公小浣熊', family:'小浣熊', kind:'refresh', site:'https://xiaohuanxiong.com/'},
  loomy:     {name:'Loomy', family:'Loomy', kind:'session', site:'https://loomy.xunfei.cn/'}
});
export const known = region => typeof region === 'string' && Object.hasOwn(catalog,region);
