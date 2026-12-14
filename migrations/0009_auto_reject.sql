-- Link only actual automatic decisions to the audit log. A previous review
-- must not take credit for an administrator's decision on the same version.
ALTER TABLE versions ADD COLUMN rejection_review_id INTEGER REFERENCES ai_reviews(id);
ALTER TABLE versions ADD COLUMN rejection_unread INTEGER NOT NULL DEFAULT 0;
CREATE INDEX versions_unread ON versions(work_id,id DESC) WHERE rejection_unread=1;
CREATE UNIQUE INDEX versions_auto_rejected ON versions(rejection_review_id) WHERE rejection_review_id IS NOT NULL;

-- Only the latest result for this exact package can close a pending submission.
-- Extract only known static findings or a file/line location from private reports.
UPDATE versions AS v
SET status='rejected',rejection_review_id=r.id,rejection_unread=1,
  reason=CASE
    WHEN r.state='high' AND r.model='未调用模型' AND instr(r.summary,'静态检查要求人工审核。')=1
      AND instr(r.summary,' 行涉及 ')>0 AND instr(r.summary,char(10))=0 AND length(r.summary)<=460
      AND substr(r.summary,-length('，需要人工核对。'))='，需要人工核对。'
      THEN '静态检查未通过。'||substr(r.summary,length('静态检查要求人工审核。')+1,
        length(r.summary)-length('静态检查要求人工审核。')-length('，需要人工核对。'))||'，请移除受限操作后再提交。'
    WHEN r.state='high' AND r.model='未调用模型'
      THEN '静态检查发现受限操作。请检查动态执行、系统命令和文件操作，移除受限代码后再提交。'
    WHEN r.state='high' AND instr(lower(r.summary),'.py（高）第 ')>0
      AND instr(r.summary,' 行') BETWEEN instr(r.summary,'（高）第 ')+6 AND 260
      AND instr(substr(r.summary,1,instr(r.summary,' 行')),char(10))=0
      THEN replace(substr(r.summary,1,instr(r.summary,' 行')+1),'（高）',' ')||
        '存在高风险操作，请检查相关调用及其影响范围，修正后再提交。'
    WHEN r.state='high'
      THEN '审核发现高风险代码。请检查数据访问、外部通信和系统操作，修正后再提交。'
    WHEN r.state='uncertain' AND instr(r.summary,'源码超过单次审核上限')=1
      THEN 'Python 源码超过 192 KiB 审核上限，请精简后再提交。'
    WHEN r.state='uncertain'
      THEN '审核无法确认代码安全性。请明确调用目标、数据来源和操作范围后再提交。'
    WHEN r.summary IN ('整包校验失败（UnidentifiedImageError）。','整包校验失败（DecompressionBombError）。')
      THEN '封面无法读取或尺寸过大，请更换为有效的 PNG 或 WebP 静态图片。'
    ELSE '作品包校验未通过。请检查 Python 语法、META 配置和配套文件，并用客户端重新导出 ZIP。'
  END
FROM ai_reviews AS r
WHERE v.status='pending' AND v.id=r.version_id AND v.sha256=r.sha256
  AND r.id=(SELECT max(id) FROM ai_reviews WHERE version_id=v.id)
  AND (r.state IN ('high','uncertain') OR (
    r.state='error' AND r.model='未调用模型' AND r.summary IN (
      '整包校验失败（ValueError）。','整包校验失败（SyntaxError）。','整包校验失败（BadZipFile）。',
      '整包校验失败（UnidentifiedImageError）。','整包校验失败（DecompressionBombError）。'
    )
  ));

-- The old validator also used "error" for invalid inputs. Keep ambiguous
-- failures (storage, SHA-256, transport, model, runtime) available for retry.
UPDATE ai_reviews SET state='uncertain' WHERE state='error'
  AND id IN (SELECT rejection_review_id FROM versions WHERE rejection_review_id IS NOT NULL);
