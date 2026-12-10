import manifest from "../yomni-manifest.json";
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
export const uiSlots = manifest.declarations.provides.slots as readonly PluginSlotDefinition[];

export const uiContributions: readonly PluginSlotContribution[] = [
  {
    "id": "yomni.app-conversations.application",
    "commands": ["yomni.toast.show", "yomni.dialog.confirm"],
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
