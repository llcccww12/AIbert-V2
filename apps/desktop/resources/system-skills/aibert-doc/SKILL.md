---
name: aibert-doc
description: Answer AIbert product questions about finding or learning skills, creating or validating skill and plugin packages, installing locally, and publishing through the private admin console with enterprise access scopes.
---

# AIbert 文档

为桌面用户和私有平台管理员解答技能与插件相关问题。按问题读取随包文档，并用用户当前语言给出可执行的入口、步骤和核对项。

- [技能包和企业技能](references/skill-packages.md)涵盖客户端学习与导入、`SKILL.md`、ZIP 和后台批量配置。
- [插件包和企业插件市场](references/plugin-packages.md)涵盖客户端创建与试装、`ghost.json`、安装包预检、版本与部门授权。

回答时先确认用户在使用桌面客户端还是管理后台、手里是源码目录还是安装包。涉及权限时区分个人本地使用与企业分发，并明确全公司和指定部门的选择。界面或版本有差异时，依据目标部署的当前页面、错误信息和实际预检结果回答。

伙伴工作区的设置说明在 `.aibert/settings/README.md`，记忆在 `.aibert/memory/`。升级会迁移旧版项目资料，保留伙伴的自定义规则。遇到同名冲突时应先读回两个版本，再决定如何合并。

如果用户要创建实际文件，先使用与目标相符的内置 Skill Creator 或 Plugin Creator，再回来核对打包和发布入口。用户只问操作方法或提供文件检查格式时，给出说明或只读结论。上传、上架和改授权按用户明确要求执行，并以后台实际提交结果确认。
