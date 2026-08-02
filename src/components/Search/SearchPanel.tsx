import React, { useState, useCallback } from "react";
import type { SearchResult } from "../../utils/types";
import "./Search.css";

interface SearchPanelProps {
  visible: boolean;
  results: SearchResult[];
  isSearching: boolean;
  onSearch: (query: string, pattern: string) => void;
  onResultClick: (result: SearchResult) => void;
  onClose: () => void;
}

export const SearchPanel: React.FC<SearchPanelProps> = ({
  visible,
  results,
  isSearching,
  onSearch,
  onResultClick,
  onClose,
}) => {
  const [query, setQuery] = useState("");
  const [pattern, setPattern] = useState("*.md");

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (query.trim()) {
        onSearch(query.trim(), pattern);
      }
    },
    [query, pattern, onSearch]
  );

  if (!visible) return null;

  return (
    <div className="search-panel">
      <div className="search-header">
        <span className="search-title">搜索</span>
        <button className="search-close" onClick={onClose}>×</button>
      </div>
      <form className="search-form" onSubmit={handleSubmit}>
        <input
          className="search-input"
          type="text"
          placeholder="搜索内容..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <input
          className="search-pattern"
          type="text"
          placeholder="文件类型 (如 *.md)"
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
        />
        <button className="search-btn" type="submit">搜索</button>
      </form>
      <div className="search-results">
        {isSearching && <div className="search-status">搜索中...</div>}
        {!isSearching && results.length === 0 && query && (
          <div className="search-status">无结果</div>
        )}
        {!isSearching &&
          results.map((r, i) => (
            <div
              key={`${r.file_path}-${r.line_number}-${i}`}
              className="search-result-item"
              onClick={() => onResultClick(r)}
            >
              <div className="result-file">
                {r.file_name}
                <span className="result-line">:{r.line_number}</span>
              </div>
              <div className="result-content">
                <span>{r.line_content.slice(0, Math.max(0, r.match_start - 20))}</span>
                <span className="result-match">
                  {r.line_content.slice(r.match_start, r.match_end)}
                </span>
                <span>{r.line_content.slice(r.match_end, r.match_end + 40)}</span>
              </div>
            </div>
          ))}
      </div>
    </div>
  );
};
