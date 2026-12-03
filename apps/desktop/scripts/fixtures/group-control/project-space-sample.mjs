// Sample project content stays in the fixture. The desktop renders the exact names and copy supplied by each group.
const samples = {
  en: ['Design delivery', 'Confirm budget', 'Review delivery checklist', 'Verify the materials with the project team before the acceptance meeting.', 'Collect requirements', 'Ada', 'Budget review.xlsx', 'Acceptance report.docx', 'Review notes'],
  'zh-CN': ['设计交付', '确认项目预算', '核对交付清单', '验收会前与项目组核对交付材料，并记录需要补充的内容。', '收集设计需求', '小周', '预算核对.xlsx', '验收报告.docx', '评审纪要'],
  'zh-TW': ['設計交付', '確認專案預算', '核對交付清單', '驗收會前與專案小組核對交付資料，並記錄需要補充的內容。', '收集設計需求', '小周', '預算核對.xlsx', '驗收報告.docx', '評審紀要'],
  ja: ['デザイン納品', '予算を確定する', '納品チェックリストを確認する', '検収会議の前にチームと納品資料を確認し、不足事項を記録する。', '要件をまとめる', '佐藤', '予算確認.xlsx', '検収レポート.docx', 'レビュー議事録'],
  ko: ['디자인 납품', '예산 확정', '납품 체크리스트 검토', '검수 회의 전에 팀과 납품 자료를 확인하고 보완 사항을 기록합니다.', '요구 사항 수집', '지민', '예산 검토.xlsx', '검수 보고서.docx', '검토 기록'],
  de: ['Designübergabe', 'Budget bestätigen', 'Übergabeliste prüfen', 'Die Unterlagen vor der Abnahme mit dem Projektteam prüfen und fehlende Inhalte vermerken.', 'Anforderungen sammeln', 'Ada', 'Budgetprüfung.xlsx', 'Abnahmebericht.docx', 'Besprechungsnotizen'],
  es: ['Entrega de diseño', 'Confirmar el presupuesto', 'Revisar la lista de entrega', 'Verificar los documentos con el equipo antes de la reunión de aceptación y registrar lo que falte.', 'Recopilar requisitos', 'Ana', 'Revisión de presupuesto.xlsx', 'Informe de aceptación.docx', 'Acta de revisión'],
  fr: ['Livraison du design', 'Confirmer le budget', 'Vérifier la liste de livraison', 'Vérifier les documents avec l’équipe avant la réunion de réception et relever les éléments manquants.', 'Recueillir les besoins', 'Ada', 'Révision du budget.xlsx', 'Rapport de réception.docx', 'Compte rendu'],
  'pt-BR': ['Entrega do design', 'Confirmar o orçamento', 'Revisar a lista de entrega', 'Verificar os documentos com a equipe antes da reunião de aceite e anotar o que falta.', 'Reunir requisitos', 'Ana', 'Revisão do orçamento.xlsx', 'Relatório de aceite.docx', 'Ata da revisão'],
  'pt-PT': ['Entrega do design', 'Confirmar o orçamento', 'Rever a lista de entrega', 'Verificar os documentos com a equipa antes da reunião de aceitação e registar o que falta.', 'Reunir requisitos', 'Ana', 'Revisão do orçamento.xlsx', 'Relatório de aceitação.docx', 'Ata da revisão'],
};

export function projectSpaceSample(locale) {
  const key = locale === 'zh-Hans-x-lzh' ? 'zh-CN' : locale === 'zh-Hant-x-lzh' ? 'zh-TW' : locale;
  const [name, todo, doing, description, done, colleague, spreadsheet, report, notes] = samples[key] ?? samples.en;
  return { name, todo, doing, description, done, colleague, spreadsheet, report, notes };
}
