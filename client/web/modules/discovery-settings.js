import { h, icon } from "./dom.js";
import { state } from "./state.js";
import { refreshCurrent } from "./router.js";
import { describeError, toast } from "./feedback.js";
import { api } from "./api.js";

function buildDiscoveryCard(result) {
  const card=h('section',{class:'card',id:'local-environment-settings'},
    h('div',{class:'card-head'},h('div',{},h('h3',{class:'card-title'},icon('search'),'本机地址自动发现'),
      h('p',{class:'card-sub'},'读取 DSH、WeChatAgent 和本机插件位置；多份安装会分别列出'))));
  const body=h('div',{class:'card-body'});
  if(result.status==='fulfilled') {
    const data=result.value;
    const rows=h('div',{class:'info-list'});
    const add=(label,value)=>rows.appendChild(h('div',{class:'info-row'},h('span',{class:'info-key'},label),h('span',{class:'info-val mono'},value||'未发现')));
    add('DSH 程序',(data.dsh||[]).map(x=>x.path).join('\n'));
    add('DSH Python',(data.dsh||[]).map(x=>x.pythonPath).filter(Boolean).join('\n'));
    add('WeChatAgent 程序',(data.wechatAgent||[]).map(x=>x.path).join('\n'));
    add('本机插件',(data.plugins||[]).map(x=>x.path+' ['+x.source+']').join('\n'));
    add('当前插件目录',data.activePlugin?.packageRoot);
    add('DSH 配置',(data.profiles||[]).map(x=>x.patchPath).join('\n'));
    const connection=data.activeWechatConnection||(data.configuredWechatConnections||[])[0]||(data.wechatConnections||[])[0];
    add('Reader 地址',connection?.readerBaseUrl);
    add('Hook 地址',connection?.hookBaseUrl);
    add('Reader 配置文件',connection?.readerConfigPath);
    body.append(rows,h('p',{class:'field-help'},data.message));
    const detected=data.suggestedClientConfig;
    if(detected) {
      body.appendChild(h('p',{class:'field-help'},detected.verified?'已通过当前管理令牌读取运行中插件的目录。':'从已注册插件的默认目录推导；服务地址尚未连通验证。'));
      body.appendChild(h('button',{class:'btn btn-outline',type:'button',onclick:async()=>{
        state.settingsForm={baseUrl:detected.baseUrl,tokenFile:detected.tokenFile,dataDir:detected.dataDir};
        state.clientSettingsDirty=true;
        await refreshCurrent(true);
        toast('检测结果已填入','请核对客户端配置卡，然后点击保存客户端配置。','info');
      }},'填入检测到的连接'));
    }
  } else body.appendChild(h('p',{class:'field-help'},'本机发现暂时不可用：'+describeError(result.reason).title));
  const scan=h('button',{class:'btn btn-outline',type:'button'},'重新检测本机地址');
  scan.addEventListener('click',async()=>{
    scan.disabled=true;
    try {card.replaceWith(buildDiscoveryCard({status:'fulfilled',value:await api.discovery(true)}));}
    catch(error){toast('检测失败',describeError(error).detail||String(error),'error');}
    finally{scan.disabled=false;}
  });
  const diagnostic=h('pre',{class:'diagnostic-result',role:'status'},'定位诊断只读取当前微信窗口，不导航、不粘贴、不点击发表。');
  const locate=h('button',{class:'btn btn-ghost',type:'button'},'只读诊断微信按钮定位');
  locate.addEventListener('click',async()=>{
    locate.disabled=true;diagnostic.textContent='正在识别当前窗口…';
    try {diagnostic.textContent=JSON.stringify(await api.locateControls(),null,2);}
    catch(error){diagnostic.textContent=describeError(error).detail||String(error);}
    finally{locate.disabled=false;}
  });
  body.append(h('div',{class:'form-footer'},scan,locate),diagnostic);
  card.appendChild(body);return card;
}

export { buildDiscoveryCard };
