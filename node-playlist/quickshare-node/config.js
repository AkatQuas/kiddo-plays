/**
 * QuickShare 配置。
 *
 * 改这里，或用环境变量覆盖（环境变量优先）：
 *
 *     QUICKSHARE_HOST
 *     QUICKSHARE_PORT
 *     QUICKSHARE_DEBUG          1 / true / yes / on
 *     QUICKSHARE_MAX_UPLOAD_MB
 *     QUICKSHARE_MAX_CONTENT_LENGTH
 *     QUICKSHARE_DATA_DIR
 */

/** 监听地址。0.0.0.0 表示本机所有网卡。 */
export const HOST = "0.0.0.0";

/** 服务端口。页面上的局域网地址和 413 提示都读这个值。 */
export const PORT = 9527;

/** 调试模式默认关闭。 */
export const DEBUG = false;

/** 单个请求的上传上限，单位 MB。当前为 1GB。 */
export const MAX_UPLOAD_MB = 1024;

/** 一条文本的内容上限。 */
export const MAX_CONTENT_LENGTH = 100_000;

/** 上传文件、文本、分类和 MD5 都放在这里。相对路径相对于项目根目录。 */
export const DATA_DIR = "data";
