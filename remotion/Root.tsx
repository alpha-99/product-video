import React from "react";
import { Composition } from "remotion";
import { COMPONENTS } from "./component-map";
import { TEMPLATES } from "../src/shared/template.schema";

/**
 * 商品线 Root：模板注册表 compositionId → React Component + 时长 + 默认配置（方案 7.1）。
 * 科普线使用独立的 remotion/knowledge.Root.tsx 注册，双内容线隔离，互不污染。
 */
export const RemotionRoot: React.FC = () => (
  <>
    {TEMPLATES.map((template) => (
      <Composition
        key={template.id}
        id={template.compositionId}
        component={COMPONENTS[template.id]}
        durationInFrames={template.durationSec * template.fps}
        fps={template.fps}
        width={template.width}
        height={template.height}
        defaultProps={template.defaultProps}
      />
    ))}
  </>
);
