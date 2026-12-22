// Keep the result card, workflow status and toast consistent for every exit point.
export function draftOutcome(result) {
  const { image, detail, review } = result;
  if (result.imagePending || image?.requiresUserAction) {
    const id = image?.imageTask?.imageTaskId;
    return {
      title: '正文已生成，等待导入配图',
      description: id ? `请将图片放入 imports/${id}/ 后导入，再审核图文。` : '请在任务详情中导入配图后再审核。',
      tone: 'info',
    };
  }
  if (image?.errorCode) {
    return {
      title: image.errorCode === 'IMAGE_REVIEW_FAILED' ? '配图未通过审核' : '配图生成失败',
      description: image.message || image.errorCode,
      tone: 'warn',
    };
  }
  if (!review) return { title: '草稿尚未审核', description: '请在任务详情中查看进度。', tone: 'info' };
  if (!review.passed) {
    return { title: '草稿审核未通过', description: review.notes?.[0] || '请查看审核说明并修改草稿。', tone: 'warn' };
  }
  if (result.approval?.approval || detail?.approval) {
    return { title: '审核通过，等待审批', description: '请前往待审批页核对内容。', tone: 'success' };
  }
  if (detail?.task?.state === 'READY_TO_PUBLISH') {
    return { title: '审核通过，可发表', description: '核对内容后，可在任务详情中发表。', tone: 'success' };
  }
  return { title: '草稿审核通过', description: '请在任务详情中继续操作。', tone: 'success' };
}
