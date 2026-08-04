import React, { useCallback, useEffect, useRef } from "react";
import { Editor, defaultValueCtx, rootCtx } from "@milkdown/core";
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

export const MarkdownEditor: React.FC<MarkdownEditorProps> = ({ content, filePath, onChange }) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<Editor | null>(null);
  const contentRef = useRef(content);
  const loadedPathRef = useRef("");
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
        // The editor may already be disposed during a fast tab switch.
      }
      instanceRef.current = null;
    }
    if (editorRef.current) editorRef.current.innerHTML = "";
  }, []);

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
      } catch (error) {
        console.error("Failed to create editor:", error);
      }
    };

    void createEditor();
    return () => {
      cancelled = true;
      void destroyEditor();
    };
  }, [destroyEditor, filePath]);

  useEffect(() => {
    if (!instanceRef.current || !filePath || filePath !== loadedPathRef.current) return;
    if (content === contentRef.current) return;

    contentRef.current = content;
    isUpdatingRef.current = true;
    try {
      instanceRef.current.action(replaceAll(content || "", true));
    } catch (error) {
      console.error("replaceAll failed:", error);
    } finally {
      isUpdatingRef.current = false;
    }
  }, [content, filePath]);

  if (!filePath) {
    return (
      <div className="editor-container">
        <div className="editor-placeholder">
          <div className="placeholder-content">
            <span className="placeholder-icon">📝</span>
            <p>选择文件开始编辑</p>
            <p className="placeholder-hint">Ctrl+O 打开文件 · Ctrl+Shift+O 打开文件夹 · 也可直接拖入</p>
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
