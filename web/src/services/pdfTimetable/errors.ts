// 百小鸮课表 PDF 导入错误分类与排障建议（移植自 BaiXiaoXiao/utils/pdf/errors.js）
export type PdfErrorKind =
  | 'NOT_PDF'
  | 'FILE_TOO_LARGE'
  | 'ENCRYPTED'
  | 'NO_TEXT_LAYER'
  | 'UNSUPPORTED_FORMAT'
  | 'NO_COURSES'
  | 'PARSE_INCOMPLETE'
  | 'INFLATE_FAILED'
  | 'READ_FAILED'
  | 'DEFAULT';

export class PdfImportError extends Error {
  kind: PdfErrorKind;
  constructor(kind: PdfErrorKind, message: string) {
    super(message);
    this.name = 'PdfImportError';
    this.kind = kind;
  }
}

export const PDF_ERROR_HINTS: Record<PdfErrorKind, string[]> = {
  NOT_PDF: [
    '请在北化教务系统「信息查询 → 学生课表查询」页面点击「输出 PDF」保存文件',
    '不要选择截图、图片或 Word 文档'
  ],
  FILE_TOO_LARGE: [
    '教务课表 PDF 通常只有几十 KB，超过 10 MB 说明选错文件了',
    '请重新从教务课表查询页导出'
  ],
  ENCRYPTED: ['这份 PDF 带有密码或权限加密，请重新导出一份未加密的课表 PDF'],
  NO_TEXT_LAYER: [
    '截图和扫描件没有文字层，无法提取坐标与课程文字',
    '请在教务系统课表页点击「输出 PDF」导出原文件，不要截屏转 PDF'
  ],
  UNSUPPORTED_FORMAT: [
    '支持正方教务「学生课表查询」导出的表格式与列表式两种 PDF 模板',
    '请确认导出的是学生个人课表 PDF，或尝试使用旁边的「教务直连 / HTML 导入」'
  ],
  NO_COURSES: [
    '请确认选择的是「学生课表查询」导出的课表，而非空白学期或成绩单',
    '导出前请检查学年与学期是否已正确选择'
  ],
  PARSE_INCOMPLETE: [
    '为避免写入残缺课表，本次已自动中止导入',
    '建议重新从教务导出完整 PDF，或改用「教务账号直连」导入'
  ],
  INFLATE_FAILED: ['PDF 压缩流无法解压，文件可能损坏，请重新导出后再试'],
  READ_FAILED: ['浏览器读取文件失败，请重新选择或拖入课表 PDF'],
  DEFAULT: ['请确认选择的是教务系统课表查询页导出的原始 PDF 文件']
};
