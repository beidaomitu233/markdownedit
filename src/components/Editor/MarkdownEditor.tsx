import React, { useEffect, useRef, useCallback } from "react";
import { Editor, rootCtx, defaultValueCtx } from "@milkdown/core";
import { commonmark } from "@milkdown/preset-commonmark";
import { gfm } from "@milkdown/preset-gfm";
import { history } from "@milkdown/plugin-history";
import { clipboard } from "@milkdown/plugin-clipboard";
import { cursor } from "@milkdown/plugin-cursor";
import { listener, listenerCtx } from "@milkdown/plugin-listener";
import { nord } from "@milkdown/theme-nord";
import { replaceAll } from "@milkdown/utils";
import "@milkdown/theme-nord/style.css";
import "./Editor.css";

interface MarkdownEditorProps {
  content: string;
  filePath: string;
  onChange: (content: string) => void;
}

export const MarkdownEditor: React.FC<MarkdownEditorProps> = ({
  content,
  filePath,
  onChange,
}) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<Editor | null>(null);
  const contentRef = useRef(content);
  const loadedPathRef = useRef<string>("");
  const isUpdatingRef = useRef(false);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const destroyEditor = useCallback(async () => {
    if (instanceRef.current) {
      try {
        await instanceRef.current.destroy();
      } catch {
        /* ignore */
      }
      instanceRef.current = null;
    }
    if (editorRef.current) {
      editorRef.current.innerHTML = "";
    }
  }, []);

  // Create / recreate editor when filePath changes
  useEffect(() => {
    if (!filePath || !editorRef.current) return;

    let cancelled = false;
    const initialContent = content;

    const createEditor = async () => {
      await destroyEditor();
      if (cancelled || !editorRef.current) return;

      contentRef.current = initialContent;
      loadedPathRef.current = filePath;

      try {
        const editor = await Editor.make()
          .config(nord)
          .config((ctx) => {
            ctx.set(rootCtx, editorRef.current!);
            ctx.set(defaultValueCtx, initialContent || "");
            ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
              if (!isUpdatingRef.current && markdown !== contentRef.current) {
                contentRef.current = markdown;
                onChangeRef.current(markdown);
              }
            });
          })
          .use(commonmark)
          .use(gfm)
          .use(history)
          .use(clipboard)
          .use(cursor)
          .use(listener)
          .create();

        if (cancelled) {
          await editor.destroy();
          return;
        }

        instanceRef.current = editor;
      } catch (e) {
        console.error("Failed to create editor:", e);
      }
    };

    void createEditor();

    return () => {
      cancelled = true;
      void destroyEditor();
    };
    // Only recreate when path changes — content is applied via defaultValue / replaceAll
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, destroyEditor]);

  // External content updates (e.g. reload) while same file is open
  useEffect(() => {
    if (!instanceRef.current || !filePath) return;
    if (filePath !== loadedPathRef.current) return;
    if (content === contentRef.current) return;

    contentRef.current = content;
    isUpdatingRef.current = true;
    try {
      instanceRef.current.action(replaceAll(content || "", true));
    } catch (e) {
      console.error("replaceAll failed:", e);
    }
    isUpdatingRef.current = false;
  }, [content, filePath]);

  if (!filePath) {
    return (
      <div className="editor-container">
        <div className="editor-placeholder">
          <div className="placeholder-content">
            <span className="placeholder-icon">📝</span>
            <p>选择左侧文件开始编辑</p>
            <p className="placeholder-hint">右键新建 · Ctrl+N 新建文件 · Ctrl+O 打开文件夹</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="editor-container">
      <div ref={editorRef} className="milkdown-editor" />
    </div>
  );
};
