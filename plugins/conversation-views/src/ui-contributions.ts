import type { PluginKindDefinition, PluginSlotDefinition, PluginSlotContribution } from "@yomni/contracts";
export const uiKinds: readonly PluginKindDefinition[] = [
  {
    "id": "yomni.app-conversations.project-selector-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-conversations.project-navigation-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-conversations.project-state-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-conversations.composer-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  }
];
export const uiSlots: readonly PluginSlotDefinition[] = [
  {
    "id": "yomni.app-conversations.project-selector",
    "version": 1,
    "kind": {
      "id": "yomni.app-conversations.project-selector-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.project-navigation",
    "version": 1,
    "kind": {
      "id": "yomni.app-conversations.project-navigation-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.project-state",
    "version": 1,
    "kind": {
      "id": "yomni.app-conversations.project-state-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.composer",
    "version": 1,
    "kind": {
      "id": "yomni.app-conversations.composer-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.account-menu",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.account-menu-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.settings",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.settings-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.plugins",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.plugin-manager-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.connectors",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.connectors-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.tasks-entry",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.tasks-entry-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.updates-entry",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.updates-entry-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.notification-entry",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.notification-entry-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-conversations.notification-presenter",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.notification-presenter-view",
      "version": 1
    }
  }
];
export const uiContributions: readonly PluginSlotContribution[] = [
  {
    "id": "yomni.app-conversations.application",
    "target": {
      "slot": "yomni.app-shell.workspace",
      "version": 1
    },
    "content": {
      "component": {
        "module": "application",
        "export": "default"
      },
      "props": {}
    }
  },
  {
    "id": "yomni.app-conversations.window-policy",
    "target": {
      "kind": "yomni.app-shell.effects-view",
      "version": 1
    },
    "content": {
      "component": {
        "module": "window-policy",
        "export": "default"
      },
      "props": {}
    }
  }
];
