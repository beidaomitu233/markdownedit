import React from "react";
import type { OpenTab } from "../../utils/types";
import "./Tabs.css";

interface TabsProps {
  tabs: OpenTab[];
  activePath: string | null;
  onTabClick: (path: string) => void;
  onTabClose: (path: string) => void;
}

export const Tabs: React.FC<TabsProps> = ({ tabs, activePath, onTabClick, onTabClose }) => {
  if (tabs.length === 0) return null;

  return (
    <div className="tabs-bar">
      {tabs.map((tab) => (
        <div
          key={tab.path}
          className={`tab ${tab.path === activePath ? "active" : ""}`}
          onClick={() => onTabClick(tab.path)}
          title={tab.path}
        >
          <span className="tab-name">
            {tab.isDirty && <span className="tab-dirty">●</span>}
            {tab.name}
          </span>
          <button
            className="tab-close"
            onClick={(e) => {
              e.stopPropagation();
              onTabClose(tab.path);
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
};
