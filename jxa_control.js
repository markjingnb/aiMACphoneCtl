const { spawn } = require('child_process');

class JXAQueue {
  constructor() {
    this.queue = [];
    this.running = false;
  }

  push(item) {
    // Optimization: If this is a mouse move or drag event, and the last item in the queue
    // is of the same type, collapse them to prevent lag accumulation!
    if (this.queue.length > 0) {
      const last = this.queue[this.queue.length - 1];
      if (last.type === 'move' && item.type === 'move') {
        last.dx += item.dx;
        last.dy += item.dy;
        return;
      }
      if (last.type === 'drag' && item.type === 'drag') {
        last.dx += item.dx;
        last.dy += item.dy;
        return;
      }
      if (last.type === 'scroll' && item.type === 'scroll') {
        last.dy += item.dy;
        return;
      }
    }

    this.queue.push(item);
    this.next();
  }

  next() {
    if (this.running || this.queue.length === 0) return;
    this.running = true;

    const item = this.queue.shift();
    const jxaCode = this.buildJXACode(item);

    const child = spawn('osascript', ['-l', 'JavaScript']);
    let stderr = '';

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      if (code !== 0) {
        console.error(`JXA Execution Error (Type: ${item.type}):`, stderr || `Exit code ${code}`);
      }
      this.running = false;
      this.next();
    });

    child.stdin.write(jxaCode);
    child.stdin.end();
  }

  buildJXACode(item) {
    switch (item.type) {
      case 'move':
        return `
          ObjC.import("CoreGraphics");
          var event = $.CGEventCreate(null);
          var loc = $.CGEventGetLocation(event);
          var newX = loc.x + (${item.dx});
          var newY = loc.y + (${item.dy});
          var move = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, $.CGPointMake(newX, newY), $.kCGEventLeftButton);
          $.CGEventPost($.kCGHIDEventTap, move);
        `;

      case 'drag':
        return `
          ObjC.import("CoreGraphics");
          var event = $.CGEventCreate(null);
          var loc = $.CGEventGetLocation(event);
          var newX = loc.x + (${item.dx});
          var newY = loc.y + (${item.dy});
          var drag = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDragged, $.CGPointMake(newX, newY), $.kCGEventLeftButton);
          $.CGEventPost($.kCGHIDEventTap, drag);
        `;

      case 'click': {
        const button = item.button || 'left';
        const clickState = item.double ? 2 : 1;
        const downEvent = button === 'right' ? '$.kCGEventRightMouseDown' : '$.kCGEventLeftMouseDown';
        const upEvent = button === 'right' ? '$.kCGEventRightMouseUp' : '$.kCGEventLeftMouseUp';
        const btn = button === 'right' ? '$.kCGEventRightButton' : '$.kCGEventLeftButton';

        if (clickState === 2) {
          // Double click sequence
          return `
            ObjC.import("CoreGraphics");
            var event = $.CGEventCreate(null);
            var loc = $.CGEventGetLocation(event);
            
            var down1 = $.CGEventCreateMouseEvent(null, ${downEvent}, loc, ${btn});
            $.CGEventSetIntegerValueField(down1, $.kCGMouseEventClickState, 1);
            $.CGEventPost($.kCGHIDEventTap, down1);
            
            var up1 = $.CGEventCreateMouseEvent(null, ${upEvent}, loc, ${btn});
            $.CGEventSetIntegerValueField(up1, $.kCGMouseEventClickState, 1);
            $.CGEventPost($.kCGHIDEventTap, up1);
            
            var down2 = $.CGEventCreateMouseEvent(null, ${downEvent}, loc, ${btn});
            $.CGEventSetIntegerValueField(down2, $.kCGMouseEventClickState, 2);
            $.CGEventPost($.kCGHIDEventTap, down2);
            
            var up2 = $.CGEventCreateMouseEvent(null, ${upEvent}, loc, ${btn});
            $.CGEventSetIntegerValueField(up2, $.kCGMouseEventClickState, 2);
            $.CGEventPost($.kCGHIDEventTap, up2);
          `;
        } else {
          // Single click
          return `
            ObjC.import("CoreGraphics");
            var event = $.CGEventCreate(null);
            var loc = $.CGEventGetLocation(event);
            
            var down = $.CGEventCreateMouseEvent(null, ${downEvent}, loc, ${btn});
            $.CGEventPost($.kCGHIDEventTap, down);
            
            var up = $.CGEventCreateMouseEvent(null, ${upEvent}, loc, ${btn});
            $.CGEventPost($.kCGHIDEventTap, up);
          `;
        }
      }

      case 'mousedown': {
        const button = item.button || 'left';
        const downEvent = button === 'right' ? '$.kCGEventRightMouseDown' : '$.kCGEventLeftMouseDown';
        const btn = button === 'right' ? '$.kCGEventRightButton' : '$.kCGEventLeftButton';
        return `
          ObjC.import("CoreGraphics");
          var event = $.CGEventCreate(null);
          var loc = $.CGEventGetLocation(event);
          var down = $.CGEventCreateMouseEvent(null, ${downEvent}, loc, ${btn});
          $.CGEventPost($.kCGHIDEventTap, down);
        `;
      }

      case 'mouseup': {
        const button = item.button || 'left';
        const upEvent = button === 'right' ? '$.kCGEventRightMouseUp' : '$.kCGEventLeftMouseUp';
        const btn = button === 'right' ? '$.kCGEventRightButton' : '$.kCGEventLeftButton';
        return `
          ObjC.import("CoreGraphics");
          var event = $.CGEventCreate(null);
          var loc = $.CGEventGetLocation(event);
          var up = $.CGEventCreateMouseEvent(null, ${upEvent}, loc, ${btn});
          $.CGEventPost($.kCGHIDEventTap, up);
        `;
      }

      case 'scroll':
        // dy is vertical scroll, dx is horizontal scroll
        const dy = item.dy || 0;
        const dx = item.dx || 0;
        return `
          ObjC.import("CoreGraphics");
          var event = $.CGEventCreateScrollWheelEvent(null, 1, 2, ${dy}, ${dx});
          $.CGEventPost($.kCGHIDEventTap, event);
        `;

      case 'type':
        const jsonText = JSON.stringify(item.text);
        return `
          var app = Application.currentApplication();
          app.includeStandardAdditions = true;
          
          var oldClip = "";
          try {
            oldClip = app.theClipboard();
          } catch(e) {}
          
          app.setTheClipboardTo(${jsonText});
          
          var systemEvents = Application("System Events");
          systemEvents.keystroke("v", { using: "command down" });
          
          // Small delay to ensure paste completes before restoring clipboard
          delay(0.15);
          if (oldClip) {
            app.setTheClipboardTo(oldClip);
          }
        `;

      case 'key': {
        const modifiersArray = [];
        if (item.command) modifiersArray.push('"command down"');
        if (item.control) modifiersArray.push('"control down"');
        if (item.option) modifiersArray.push('"option down"');
        if (item.shift) modifiersArray.push('"shift down"');
        
        const modifiersOption = modifiersArray.length > 0 
          ? `, { using: [${modifiersArray.join(', ')}] }` 
          : '';

        if (typeof item.code === 'number') {
          return `
            var systemEvents = Application("System Events");
            systemEvents.keyCode(${item.code}${modifiersOption});
          `;
        } else {
          const char = item.code.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          return `
            var systemEvents = Application("System Events");
            systemEvents.keystroke("${char}"${modifiersOption});
          `;
        }
      }

      default:
        return ``;
    }
  }
}

const queue = new JXAQueue();

module.exports = {
  moveMouse: (dx, dy) => queue.push({ type: 'move', dx, dy }),
  dragMouse: (dx, dy) => queue.push({ type: 'drag', dx, dy }),
  click: (button = 'left', double = false) => queue.push({ type: 'click', button, double }),
  mouseDown: (button = 'left') => queue.push({ type: 'mousedown', button }),
  mouseUp: (button = 'left') => queue.push({ type: 'mouseup', button }),
  scroll: (dy) => queue.push({ type: 'scroll', dy }),
  typeText: (text) => queue.push({ type: 'type', text }),
  pressKey: (code, options = {}) => queue.push({ type: 'key', code, ...options })
};
