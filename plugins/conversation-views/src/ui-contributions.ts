import type { PluginKindDefinition, PluginSlotDefinition, PluginSlotContribution } from "@anypal/contracts";
export const uiKinds: readonly PluginKindDefinition[] = [
  {
    "id": "pal.app-conversations.project-selector-view",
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
    "id": "pal.app-conversations.project-navigation-view",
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
    "id": "pal.app-conversations.project-state-view",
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
    "id": "pal.app-conversations.composer-view",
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
    "id": "pal.app-conversations.project-selector",
    "version": 1,
    "kind": {
      "id": "pal.app-conversations.project-selector-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.project-navigation",
    "version": 1,
    "kind": {
      "id": "pal.app-conversations.project-navigation-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.project-state",
    "version": 1,
    "kind": {
      "id": "pal.app-conversations.project-state-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.composer",
    "version": 1,
    "kind": {
      "id": "pal.app-conversations.composer-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.account-menu",
    "version": 1,
    "kind": {
      "id": "pal.app-shell.account-menu-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.settings",
    "version": 1,
    "kind": {
      "id": "pal.app-shell.settings-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.plugins",
    "version": 1,
    "kind": {
      "id": "pal.app-shell.plugin-manager-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.connectors",
    "version": 1,
    "kind": {
      "id": "pal.app-shell.connectors-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.tasks-entry",
    "version": 1,
    "kind": {
      "id": "pal.app-shell.tasks-entry-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.updates-entry",
    "version": 1,
    "kind": {
      "id": "pal.app-shell.updates-entry-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.notification-entry",
    "version": 1,
    "kind": {
      "id": "pal.app-shell.notification-entry-view",
      "version": 1
    }
  },
  {
    "id": "pal.app-conversations.notification-presenter",
    "version": 1,
    "kind": {
      "id": "pal.app-shell.notification-presenter-view",
      "version": 1
    }
  }
];
export const uiContributions: readonly PluginSlotContribution[] = [
  {
    "id": "pal.app-conversations.application",
    "target": {
      "slot": "pal.app-shell.workspace",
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
    "id": "pal.app-conversations.window-policy",
    "target": {
      "kind": "pal.app-shell.effects-view",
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
