/* --------------------------------------------------------------------------
 * 首次配置教程数据
 * 说明：命令/路径按本机已验证环境写死为“可复制”的形式；换机器时替换项目根、
 * DSH Python 路径、wxid 与 WeChatAgent 安装路径即可。所有命令只做读取/启动，
 * 教程页面本身从不调用批准/发表/取消/暂停等写 API。
 * ------------------------------------------------------------------------ */
// 首次配置：按当前 EXE 与服务端契约编写，不包含网络代理设置。
const SETUP_ROOT = 'D:\\dsh插插\\dsh-moments-agent';

const SETUP_DSH_PYTHON = 'D:\\dsh\\resources\\runtime\\primary-runtime\\dependencies\\python\\python.exe';

const SETUP_PROFILE_PATCH = '%USERPROFILE%\\.dsh\\profiles\\desktop\\cordis.patch.yml';

const SETUP_WECHATBOT = 'D:\\wechatbot';

const SETUP_ACCOUNT = '你的真实 wxid';

const SETUP_CLIENT_VERSION = '4.1.10.27';

const SETUP_STEP_IDS = ['plugin', 'model', 'wechatagent', 'account', 'executor', 'config'];

export { SETUP_DSH_PYTHON, SETUP_PROFILE_PATCH, SETUP_ROOT, SETUP_STEP_IDS };
