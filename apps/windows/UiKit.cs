using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>Windows 端统一配色与自绘控件：暖白纸感 + 墨绿强调，圆角卡片与轻量列表。</summary>
public static class Ui
{
    public static readonly Color Bg = Color.FromArgb(0xF3, 0xF2, 0xEE);
    public static readonly Color Sidebar = Color.FromArgb(0xFA, 0xF9, 0xF6);
    public static readonly Color Card = Color.FromArgb(0xFF, 0xFF, 0xFF);
    public static readonly Color Field = Color.FromArgb(0xFB, 0xFA, 0xF7);
    public static readonly Color Ink = Color.FromArgb(0x1B, 0x1A, 0x17);
    public static readonly Color Ink2 = Color.FromArgb(0x4E, 0x4C, 0x45);
    public static readonly Color Muted = Color.FromArgb(0x7D, 0x7A, 0x72);
    public static readonly Color Faint = Color.FromArgb(0xA5, 0xA1, 0x98);
    public static readonly Color Line = Color.FromArgb(0xE8, 0xE5, 0xDE);
    public static readonly Color LineSoft = Color.FromArgb(0xF0, 0xEE, 0xE9);
    public static readonly Color Chip = Color.FromArgb(0xF1, 0xEF, 0xEA);
    public static readonly Color Accent = Color.FromArgb(0x1F, 0x6F, 0x5C);
    public static readonly Color AccentWeak = Color.FromArgb(0xEA, 0xF2, 0xEF);
    public static readonly Color Warn = Color.FromArgb(0xB4, 0x53, 0x09);
    public static readonly Color WarnWeak = Color.FromArgb(0xFB, 0xF3, 0xE6);
    public static readonly Color Danger = Color.FromArgb(0xB4, 0x23, 0x18);
    public static readonly Color DangerWeak = Color.FromArgb(0xFB, 0xED, 0xEA);
    public static readonly Color Blue = Color.FromArgb(0x3B, 0x6F, 0xD4);
    public static readonly Color BlueWeak = Color.FromArgb(0xEE, 0xF4, 0xFC);

    public static Font F(float size, bool bold = false) =>
        new("Microsoft YaHei UI", size, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Point);

    public static GraphicsPath Rounded(Rectangle r, int radius)
    {
        var path = new GraphicsPath();
        if (radius <= 0 || r.Width <= 1 || r.Height <= 1)
        {
            path.AddRectangle(r);
            return path;
        }
        var d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    public static void FillRounded(Graphics g, Color color, Rectangle r, int radius)
    {
        using var path = Rounded(r, radius);
        using var brush = new SolidBrush(color);
        g.FillPath(brush, path);
    }

    public static void DrawRounded(Graphics g, Color fill, Color? border, Rectangle r, int radius)
    {
        using var path = Rounded(r, radius);
        using var brush = new SolidBrush(fill);
        g.FillPath(brush, path);
        if (border is { } bc)
        {
            using var pen = new Pen(bc, 1f);
            g.DrawPath(pen, path);
        }
    }

    public static void ApplyForm(Form f)
    {
        f.BackColor = Bg;
        f.ForeColor = Ink;
        f.Font = F(9.5f);
    }

    public static Label Label(string text, float size = 9.5f, Color? color = null, bool bold = false)
        => new()
        {
            Text = text,
            AutoSize = true,
            Font = F(size, bold),
            ForeColor = color ?? Ink,
            BackColor = Color.Transparent,
            Margin = new Padding(0),
        };

    public static void StyleCombo(ComboBox combo)
    {
        combo.FlatStyle = FlatStyle.Flat;
        combo.BackColor = Field;
        combo.ForeColor = Ink;
        combo.Font = F(9.5f);
        combo.Height = 34;
    }
}

public enum UiButtonKind { Primary, Secondary, Soft, Ghost, Danger, SoftDanger }

/// <summary>统一按钮：主色强调、白底描边、浅色强调、文字链接、危险与浅危险；也用于侧栏选中态。</summary>
public sealed class UiButton : Button
{
    private bool _hover;
    private bool _down;
    private readonly UiButtonKind _kind;

    public bool LeftAlign { get; set; }
    public bool Selected { get; set; }
    public int Radius { get; set; } = 12;

    public UiButton(string text, UiButtonKind kind = UiButtonKind.Secondary, Action? onClick = null)
    {
        _kind = kind;
        Text = text;
        Font = Ui.F(9.5f, kind == UiButtonKind.Primary);
        Cursor = Cursors.Hand;
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        UseVisualStyleBackColor = false;
        BackColor = Color.Transparent;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        Height = 36;
        if (onClick != null) Click += (_, _) => onClick();
    }

    protected override void OnMouseEnter(EventArgs e)
    {
        _hover = true;
        Invalidate();
        base.OnMouseEnter(e);
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        _hover = false;
        _down = false;
        Invalidate();
        base.OnMouseLeave(e);
    }

    protected override void OnMouseDown(MouseEventArgs mevent)
    {
        _down = true;
        Invalidate();
        base.OnMouseDown(mevent);
    }

    protected override void OnMouseUp(MouseEventArgs mevent)
    {
        _down = false;
        Invalidate();
        base.OnMouseUp(mevent);
    }

    protected override void OnEnabledChanged(EventArgs e)
    {
        Invalidate();
        base.OnEnabledChanged(e);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var parentColor = Parent?.BackColor is { A: 255 } pc ? pc : Ui.Bg;
        using (var bg = new SolidBrush(parentColor)) g.FillRectangle(bg, ClientRectangle);

        Color fill, border, text;
        switch (_kind)
        {
            case UiButtonKind.Primary:
                fill = _hover ? Color.FromArgb(0x18, 0x5B, 0x4B) : Ui.Accent;
                border = fill;
                text = Color.White;
                break;
            case UiButtonKind.Soft:
                fill = _hover ? Color.FromArgb(0xDC, 0xEC, 0xE6) : Ui.AccentWeak;
                border = fill;
                text = Ui.Accent;
                break;
            case UiButtonKind.Ghost:
                fill = Selected ? Ui.AccentWeak : (_hover ? Color.FromArgb(0xEE, 0xEC, 0xE6) : parentColor);
                border = fill;
                text = Selected ? Ui.Accent : Ui.Ink2;
                break;
            case UiButtonKind.Danger:
                fill = _hover ? Color.FromArgb(0xA2, 0x1F, 0x15) : Ui.Danger;
                border = fill;
                text = Color.White;
                break;
            case UiButtonKind.SoftDanger:
                fill = _hover ? Color.FromArgb(0xF7, 0xDF, 0xDB) : Ui.DangerWeak;
                border = fill;
                text = Ui.Danger;
                break;
            default:
                fill = _hover ? Color.White : Color.White;
                border = _hover ? Color.FromArgb(0xCF, 0xCB, 0xC2) : Ui.Line;
                text = Ui.Ink;
                break;
        }
        if (_down) fill = ControlPaint.Dark(fill, 0.04f);
        if (!Enabled)
        {
            fill = Color.FromArgb(0xF2, 0xF0, 0xEC);
            border = Ui.LineSoft;
            text = Ui.Faint;
        }
        var rect = new Rectangle(0, 0, Width - 1, Height - 1);
        Ui.DrawRounded(g, fill, border, rect, Radius);
        var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis |
                    TextFormatFlags.NoPrefix | (LeftAlign ? TextFormatFlags.Left : TextFormatFlags.HorizontalCenter);
        var textRect = LeftAlign ? new Rectangle(16, 0, Width - 24, Height) : new Rectangle(4, 0, Width - 8, Height);
        TextRenderer.DrawText(g, Text, Font, textRect, text, flags);
        if (Focused && ShowFocusCues)
        {
            using var pen = new Pen(Color.FromArgb(0x80, Ui.Accent), 1f) { DashStyle = DashStyle.Dot };
            using var path = Ui.Rounded(Rectangle.Inflate(rect, -3, -3), Math.Max(4, Radius - 3));
            g.DrawPath(pen, path);
        }
    }
}

public sealed class UiCard : Panel
{
    public int Radius { get; set; } = 18;
    public Color Fill { get; set; } = Ui.Card;
    public Color? BorderColor { get; set; } = Color.FromArgb(0x14, 0x1B, 0x1A, 0x17);
    public bool Shadow { get; set; } = true;

    public UiCard()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        BackColor = Ui.Card;
        Padding = new Padding(14);
    }

    protected override void OnResize(EventArgs eventargs)
    {
        base.OnResize(eventargs);
        UpdateRoundedRegion();
    }

    private void UpdateRoundedRegion()
    {
        if (Width <= 2 || Height <= 2)
        {
            Region = null;
            return;
        }
        var old = Region;
        using var path = Ui.Rounded(new Rectangle(0, 0, Width, Height), Radius);
        Region = new Region(path);
        old?.Dispose();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var parentColor = Parent?.BackColor is { A: 255 } pc ? pc : Ui.Bg;
        using (var bg = new SolidBrush(parentColor)) g.FillRectangle(bg, ClientRectangle);
        var r = new Rectangle(2, 2, Width - 5, Height - 5);
        if (Shadow)
        {
            Ui.DrawRounded(g, Color.FromArgb(10, 27, 26, 23), null, new Rectangle(r.X, r.Y + 2, r.Width, r.Height), Radius);
        }
        Ui.DrawRounded(g, Fill, BorderColor, r, Radius);
        base.OnPaint(e);
    }
}

/// <summary>圆角纯色容器（分段选中条、代码/多行输入底座等）；子控件由圆角 Region 裁剪。</summary>
public sealed class UiPill : Panel
{
    private Color _fill = Ui.Chip;

    public Color Fill
    {
        get => _fill;
        set
        {
            _fill = value;
            BackColor = value;
            Invalidate();
        }
    }

    public Color? BorderColor { get; set; }
    public int Radius { get; set; } = 12;

    public UiPill()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        BackColor = _fill;
    }

    protected override void OnResize(EventArgs eventargs)
    {
        base.OnResize(eventargs);
        if (Width <= 2 || Height <= 2)
        {
            Region = null;
            return;
        }
        var old = Region;
        using var path = Ui.Rounded(new Rectangle(0, 0, Width, Height), Radius);
        Region = new Region(path);
        old?.Dispose();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var parentColor = Parent?.BackColor is { A: 255 } pc ? pc : Ui.Card;
        using (var bg = new SolidBrush(parentColor)) g.FillRectangle(bg, ClientRectangle);
        Ui.DrawRounded(g, _fill, BorderColor, new Rectangle(0, 0, Width - 1, Height - 1), Radius);
        base.OnPaint(e);
    }
}

/// <summary>带圆角底、聚焦描边与自绘占位提示的文本输入框。</summary>
public sealed class UiTextBox : UserControl
{
    public readonly TextBox Box = new();
    private Label? _placeholder;
    private readonly string _placeholderText;
    private bool _focused;

    public string Value { get => Box.Text; set => Box.Text = value; }
    public TextBox Inner => Box;

    public UiTextBox(string placeholder = "", bool multiline = false, bool password = false)
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        BackColor = Ui.Bg;
        TabStop = false;
        Height = multiline ? 84 : 38;
        _placeholderText = placeholder;

        Box.BorderStyle = BorderStyle.None;
        Box.BackColor = Ui.Field;
        Box.ForeColor = Ui.Ink;
        Box.Font = Ui.F(10f);
        Box.Multiline = multiline;
        Box.UseSystemPasswordChar = password;
        if (multiline) Box.ScrollBars = ScrollBars.Vertical;
        Box.GotFocus += (_, _) => { _focused = true; UpdatePlaceholder(); Invalidate(); };
        Box.LostFocus += (_, _) => { _focused = false; UpdatePlaceholder(); Invalidate(); };
        Box.TextChanged += (_, _) => UpdatePlaceholder();
        Box.FontChanged += (_, _) => { if (_placeholder != null) _placeholder.Font = Box.Font; };

        _placeholder = new Label
        {
            Text = placeholder,
            AutoSize = false,
            BackColor = Ui.Field,
            ForeColor = Ui.Faint,
            Font = Box.Font,
            TextAlign = multiline ? ContentAlignment.TopLeft : ContentAlignment.MiddleLeft,
            UseMnemonic = false,
            Cursor = Cursors.IBeam,
        };
        _placeholder.Click += (_, _) => Box.Focus();

        Controls.Add(Box);
        Controls.Add(_placeholder);
        UpdatePlaceholder();
        OnResize(EventArgs.Empty);
    }

    private void UpdatePlaceholder()
    {
        if (_placeholder == null) return;
        _placeholder.Visible = _placeholderText.Length > 0 && Box.TextLength == 0 && !Box.Focused;
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        const int inset = 12;
        if (Box.Multiline)
        {
            Box.SetBounds(inset, 9, Math.Max(10, Width - inset * 2), Math.Max(10, Height - 18));
            _placeholder?.SetBounds(Box.Left + 1, Box.Top + 1, Math.Max(10, Box.Width - (Box.ScrollBars == ScrollBars.Vertical ? 22 : 4)), Math.Max(10, Box.Height - 2));
        }
        else
        {
            Box.SetBounds(inset, Math.Max(6, (Height - Box.PreferredHeight) / 2), Math.Max(10, Width - inset * 2), Box.PreferredHeight);
            _placeholder?.SetBounds(Box.Left + 1, Box.Top, Math.Max(10, Box.Width - 2), Box.Height);
        }
        _placeholder?.BringToFront();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var bg = new SolidBrush(Parent?.BackColor is { A: 255 } pc ? pc : Ui.Bg))
            g.FillRectangle(bg, ClientRectangle);
        Ui.DrawRounded(g, Ui.Field, _focused ? Ui.Accent : Ui.Line,
            new Rectangle(0, 0, Width - 1, Height - 1), 11);
    }
}

/// <summary>圆角下拉选择：替代原生 ComboBox，统一字号、配色与弹出菜单样式。</summary>
public sealed class UiSelect : Control
{
    private readonly List<string> _items = new();
    private int _selectedIndex = -1;
    private bool _hover;
    private bool _open;
    private ToolStripDropDown? _drop;

    public List<string> Items => _items;
    public event EventHandler? SelectedIndexChanged;

    public int SelectedIndex
    {
        get => _selectedIndex;
        set
        {
            var next = value < 0 || value >= _items.Count ? -1 : value;
            if (_selectedIndex == next) return;
            _selectedIndex = next;
            Invalidate();
            SelectedIndexChanged?.Invoke(this, EventArgs.Empty);
        }
    }

    public string? SelectedItem => _selectedIndex >= 0 && _selectedIndex < _items.Count ? _items[_selectedIndex] : null;

    public UiSelect()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.Selectable, true);
        BackColor = Ui.Card;
        Height = 38;
        Font = Ui.F(9.5f);
        Cursor = Cursors.Hand;
        TabStop = true;
    }

    private void OpenDropDown()
    {
        if (!Enabled || _items.Count == 0 || _open) return;
        _open = true;
        Invalidate();
        var width = Math.Max(Width, 140);
        var menu = new ContextMenuStrip
        {
            ShowImageMargin = false,
            ShowCheckMargin = false,
            Padding = new Padding(4),
            BackColor = Ui.Card,
            Renderer = new WarmMenuRenderer(),
            MinimumSize = new Size(width, 0),
        };
        for (var i = 0; i < _items.Count; i++)
        {
            var idx = i;
            var item = new ToolStripMenuItem(_items[i])
            {
                AutoSize = false,
                Width = width - 10,
                Height = 32,
                Font = Ui.F(9.5f, i == _selectedIndex),
                ForeColor = Ui.Ink,
                BackColor = Ui.Card,
                Padding = new Padding(6, 0, 6, 0),
            };
            item.Click += (_, _) => { SelectedIndex = idx; };
            menu.Items.Add(item);
        }
        menu.Closed += (_, _) =>
        {
            _open = false;
            _drop = null;
            Invalidate();
        };
        _drop = menu;
        menu.Show(this, new Point(0, Height + 2));
    }

    protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (e.Button == MouseButtons.Left && Enabled)
        {
            Focus();
            OpenDropDown();
        }
        base.OnMouseDown(e);
    }

    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
    protected override void OnEnabledChanged(EventArgs e) { Invalidate(); base.OnEnabledChanged(e); }

    protected override bool IsInputKey(Keys keyData) =>
        keyData is Keys.Up or Keys.Down or Keys.Enter or Keys.Space ||
        base.IsInputKey(keyData);

    protected override void OnKeyDown(KeyEventArgs e)
    {
        if (e.KeyCode is Keys.Down or Keys.Up && _items.Count > 0 && !_open)
        {
            var delta = e.KeyCode == Keys.Down ? 1 : -1;
            var next = _selectedIndex < 0 ? (delta > 0 ? 0 : _items.Count - 1) : Math.Clamp(_selectedIndex + delta, 0, _items.Count - 1);
            SelectedIndex = next;
            e.Handled = true;
        }
        else if (e.KeyCode is Keys.Enter or Keys.Space && !_open)
        {
            OpenDropDown();
            e.Handled = true;
        }
        base.OnKeyDown(e);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var parentColor = Parent?.BackColor is { A: 255 } pc ? pc : Ui.Card;
        using (var bg = new SolidBrush(parentColor)) g.FillRectangle(bg, ClientRectangle);
        var border = !Enabled ? Ui.LineSoft
            : (_open || Focused) ? Ui.Accent
            : _hover ? Color.FromArgb(0xC9, 0xC5, 0xBB)
            : Ui.Line;
        Ui.DrawRounded(g, Enabled ? Ui.Field : Color.FromArgb(0xF7, 0xF5, 0xF1), border,
            new Rectangle(0, 0, Width - 1, Height - 1), 11);
        var selected = SelectedItem;
        var textColor = !Enabled ? Ui.Faint : (selected == null ? Ui.Faint : Ui.Ink);
        TextRenderer.DrawText(g, selected ?? "", Font, new Rectangle(13, 0, Math.Max(10, Width - 42), Height), textColor,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        using var pen = new Pen(Enabled ? Ui.Muted : Ui.Faint, 1.6f)
        {
            StartCap = LineCap.Round,
            EndCap = LineCap.Round,
            LineJoin = LineJoin.Round,
        };
        var cx = Width - 21;
        var cy = Height / 2 - 1;
        g.DrawLines(pen, new[]
        {
            new Point(cx - 4, cy - 2),
            new Point(cx, cy + 2),
            new Point(cx + 4, cy - 2),
        });
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _drop?.Dispose();
        base.Dispose(disposing);
    }

    private sealed class WarmColorTable : ProfessionalColorTable
    {
        public override Color ToolStripDropDownBackground => Ui.Card;
        public override Color MenuBorder => Ui.Line;
        public override Color MenuItemBorder => Color.Transparent;
        public override Color MenuItemSelected => Ui.AccentWeak;
        public override Color MenuItemSelectedGradientBegin => Ui.AccentWeak;
        public override Color MenuItemSelectedGradientEnd => Ui.AccentWeak;
        public override Color ImageMarginGradientBegin => Ui.Card;
        public override Color ImageMarginGradientMiddle => Ui.Card;
        public override Color ImageMarginGradientEnd => Ui.Card;
    }

    private sealed class WarmMenuRenderer : ToolStripProfessionalRenderer
    {
        public WarmMenuRenderer() : base(new WarmColorTable()) { RoundedEdges = false; }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            if (e.Item.Selected && e.Item.Enabled)
                Ui.FillRounded(e.Graphics, Ui.AccentWeak, new Rectangle(2, 1, e.Item.Width - 4, e.Item.Height - 2), 8);
            else
                base.OnRenderMenuItemBackground(e);
        }
    }
}

/// <summary>圆角数值输入，包裹无边框 NumericUpDown，保持与其他输入框一致的外观。</summary>
public sealed class UiNumber : UserControl
{
    private readonly NumericUpDown _box = new();
    private bool _focused;

    public decimal Minimum { get => _box.Minimum; set => _box.Minimum = value; }
    public decimal Maximum { get => _box.Maximum; set => _box.Maximum = value; }
    public decimal Value { get => _box.Value; set => _box.Value = value; }
    public decimal Increment { get => _box.Increment; set => _box.Increment = value; }
    public int DecimalPlaces { get => _box.DecimalPlaces; set => _box.DecimalPlaces = value; }
    public event EventHandler? ValueChanged { add => _box.ValueChanged += value; remove => _box.ValueChanged -= value; }

    public UiNumber()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        BackColor = Ui.Field;
        TabStop = false;
        Height = 38;
        _box.BorderStyle = BorderStyle.None;
        _box.BackColor = Ui.Field;
        _box.ForeColor = Ui.Ink;
        _box.Font = Ui.F(9.5f);
        _box.Minimum = 0;
        _box.Maximum = 1000000;
        _box.Increment = 1;
        _box.GotFocus += (_, _) => { _focused = true; Invalidate(); };
        _box.LostFocus += (_, _) => { _focused = false; Invalidate(); };
        Controls.Add(_box);
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        _box.SetBounds(10, Math.Max(4, (Height - 26) / 2), Math.Max(20, Width - 18), 26);
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (Enabled) _box.Focus();
    }

    protected override void OnEnabledChanged(EventArgs e) { Invalidate(); base.OnEnabledChanged(e); }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var bg = new SolidBrush(Parent?.BackColor is { A: 255 } pc ? pc : Ui.Card))
            g.FillRectangle(bg, ClientRectangle);
        Ui.DrawRounded(g, Enabled ? Ui.Field : Color.FromArgb(0xF7, 0xF5, 0xF1), _focused ? Ui.Accent : Ui.Line,
            new Rectangle(0, 0, Width - 1, Height - 1), 11);
    }
}

/// <summary>iOS 风格任务行：左侧圆圈、标题/元信息、右侧操作或文字。</summary>
public sealed class UiItem : Control
{
    private bool _hover;
    private bool _circleHover;
    private bool _menuHover;

    public string Title { get; set; } = "";
    public string Meta { get; set; } = "";
    public string RightText { get; set; } = "";
    public Color RightColor { get; set; } = Ui.Muted;
    public bool Done { get; set; }
    public bool Skipped { get; set; }
    public bool Warn { get; set; }
    public bool ShowCircle { get; set; } = true;
    public bool ShowMenu { get; set; } = true;
    public bool ShowSeparator { get; set; } = true;
    public bool StrongRight { get; set; }
    public Action? OnOpen { get; set; }
    public Action? OnToggle { get; set; }
    public Action? OnMenu { get; set; }

    public UiItem()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        BackColor = Color.Transparent;
        Height = 58;
        Cursor = Cursors.Hand;
        Font = Ui.F(10f);
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        var circle = ShowCircle && e.X < 46;
        var menu = ShowMenu && e.X >= Width - 42;
        if (circle != _circleHover || menu != _menuHover)
        {
            _circleHover = circle;
            _menuHover = menu;
            Invalidate();
        }
        base.OnMouseMove(e);
    }

    protected override void OnMouseEnter(EventArgs e)
    {
        _hover = true;
        Invalidate();
        base.OnMouseEnter(e);
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        _hover = _circleHover = _menuHover = false;
        Invalidate();
        base.OnMouseLeave(e);
    }

    protected override void OnMouseClick(MouseEventArgs e)
    {
        base.OnMouseClick(e);
        if (e.Button != MouseButtons.Left) return;
        if (ShowCircle && e.X < 46)
        {
            OnToggle?.Invoke();
            return;
        }
        if (ShowMenu && e.X >= Width - 42)
        {
            OnMenu?.Invoke();
            return;
        }
        OnOpen?.Invoke();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var parentColor = Parent?.BackColor is { A: 255 } pc ? pc : Ui.Card;
        using (var bg = new SolidBrush(_hover ? Color.FromArgb(0xFA, 0xF9, 0xF6) : parentColor))
            g.FillRectangle(bg, ClientRectangle);

        const int circleSize = 24;
        if (ShowCircle)
        {
            var circleRect = new Rectangle(16, (Height - circleSize) / 2, circleSize, circleSize);
            if (Done || Skipped)
            {
                Ui.DrawRounded(g, Done ? Ui.Accent : Ui.Chip, Done ? Ui.Accent : Ui.Chip, circleRect, circleSize / 2);
                var mark = Done ? "✓" : "–";
                TextRenderer.DrawText(g, mark, Ui.F(8.5f, true), circleRect,
                    Done ? Color.White : Ui.Muted, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
            else
            {
                Ui.DrawRounded(g, Ui.Card, _circleHover ? Ui.Accent : Color.FromArgb(0xC9, 0xC5, 0xBB), circleRect, circleSize / 2);
            }
        }

        var left = ShowCircle ? 52 : 16;
        var right = Width - (ShowMenu ? 42 : 14);
        if (!string.IsNullOrEmpty(RightText)) right -= 96;
        var titleColor = Done || Skipped ? Ui.Faint : Ui.Ink;
        var titleFont = Ui.F(10.5f, false);
        var titleRect = string.IsNullOrEmpty(Meta)
            ? new Rectangle(left, 0, Math.Max(20, right - left), Height)
            : new Rectangle(left, 9, Math.Max(20, right - left), 24);
        var flags = TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix;
        TextRenderer.DrawText(g, Title, titleFont, titleRect, titleColor, flags);
        if (Done || Skipped)
        {
            var sz = TextRenderer.MeasureText(g, Title, titleFont, new Size(titleRect.Width, titleRect.Height), flags);
            var lineW = Math.Min(titleRect.Width, sz.Width);
            using var pen = new Pen(Ui.Faint, 1f);
            var mid = titleRect.Y + titleRect.Height / 2;
            g.DrawLine(pen, titleRect.X, mid, titleRect.X + lineW, mid);
        }
        if (!string.IsNullOrEmpty(Meta))
        {
            var metaRect = new Rectangle(left, 32, Math.Max(20, right - left), 18);
            TextRenderer.DrawText(g, Meta, Ui.F(8.5f), metaRect, Warn ? Ui.Warn : Ui.Muted, flags);
        }
        if (!string.IsNullOrEmpty(RightText))
        {
            var rr = new Rectangle(right + 2, 0, 92, Height);
            TextRenderer.DrawText(g, RightText, Ui.F(8.5f, StrongRight), rr, RightColor,
                TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        }
        if (ShowMenu)
        {
            var mr = new Rectangle(Width - 42, 0, 42, Height);
            if (_menuHover)
                Ui.FillRounded(g, Ui.Chip, Rectangle.Inflate(mr, -8, -14), 8);
            TextRenderer.DrawText(g, "⋯", Ui.F(13f), mr, _menuHover ? Ui.Ink2 : Ui.Faint,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }
        if (ShowSeparator)
        {
            using var sep = new Pen(Ui.LineSoft, 1f);
            g.DrawLine(sep, left, Height - 1, Width - 14, Height - 1);
        }
    }
}

/// <summary>细进度条，用于今日完成度与目标进度。</summary>
public sealed class UiBar : Control
{
    public double Value { get; set; }
    public Color Fill { get; set; } = Ui.Accent;
    public Color Track { get; set; } = Color.FromArgb(0xE4, 0xE7, 0xE4);
    public int Radius { get; set; } = 4;

    public UiBar()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        Height = 7;
        BackColor = Color.Transparent;
    }

    public void SetValue(double v)
    {
        Value = Math.Max(0, Math.Min(1, v));
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var bg = new SolidBrush(Parent?.BackColor is { A: 255 } pc ? pc : Ui.Card))
            g.FillRectangle(bg, ClientRectangle);
        Ui.FillRounded(g, Track, new Rectangle(0, 0, Width, Height), Height / 2);
        var w = (int)Math.Round(Width * Value);
        if (w > 0) Ui.FillRounded(g, Fill, new Rectangle(0, 0, Math.Max(Height, w), Height), Height / 2);
    }
}

/// <summary>统计柱状图：浅色总量背景柱 + 深色完成柱，附基线、零值刻度与首尾日期。</summary>
public sealed class UiBarChart : Control
{
    public double[] Values { get; set; } = Array.Empty<double>();
    public double[]? Totals { get; set; }
    public string LeftLabel { get; set; } = "";
    public string RightLabel { get; set; } = "";
    public Color Fill { get; set; } = Ui.Accent;
    public Color Track { get; set; } = Color.FromArgb(0xE7, 0xE9, 0xE4);

    public UiBarChart()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        Height = 150;
        BackColor = Color.Transparent;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var bg = new SolidBrush(Parent?.BackColor is { A: 255 } pc ? pc : Ui.Card))
            g.FillRectangle(bg, ClientRectangle);
        if (Values.Length == 0) return;

        var max = 1.0;
        foreach (var v in Values) max = Math.Max(max, v);
        if (Totals != null) foreach (var v in Totals) max = Math.Max(max, v);

        var hasLabels = LeftLabel.Length > 0 || RightLabel.Length > 0;
        var baseline = Height - (hasLabels ? 20 : 4);
        var top = 8;
        var usable = Math.Max(10, baseline - top);

        // 横向辅助线与基线
        using (var gridPen = new Pen(Color.FromArgb(0xF1, 0xEF, 0xEA), 1f))
        {
            for (var i = 1; i <= 3; i++)
            {
                var y = baseline - (int)Math.Round(usable * i / 4.0);
                g.DrawLine(gridPen, 0, y, Width, y);
            }
        }
        using (var basePen = new Pen(Ui.Line, 1f))
            g.DrawLine(basePen, 0, baseline, Width, baseline);

        var slot = (float)Width / Values.Length;
        var barW = Math.Clamp(slot * 0.56f, 3f, 18f);
        for (var i = 0; i < Values.Length; i++)
        {
            var x = i * slot + (slot - barW) / 2f;
            var total = Totals != null && i < Totals.Length ? Totals[i] : 0;
            if (total > 0)
            {
                var h = Math.Max(4f, (float)(total / max * usable));
                Ui.FillRounded(g, Track, Rectangle.Round(new RectangleF(x, baseline - h, barW, h)), 3);
            }
            else
            {
                // 空白日留一个小刻度，保证时间轴连续可读
                Ui.FillRounded(g, Color.FromArgb(0xF0, 0xEE, 0xE9), Rectangle.Round(new RectangleF(x, baseline - 3, barW, 3)), 1);
            }
            if (Values[i] > 0)
            {
                var h = Math.Max(4f, (float)(Values[i] / max * usable));
                Ui.FillRounded(g, Fill, Rectangle.Round(new RectangleF(x, baseline - h, barW, h)), 3);
            }
        }

        if (hasLabels)
        {
            var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis;
            if (LeftLabel.Length > 0)
                TextRenderer.DrawText(g, LeftLabel, Ui.F(8f), new Rectangle(0, Height - 17, Width / 2, 16), Ui.Faint, flags | TextFormatFlags.Left);
            if (RightLabel.Length > 0)
                TextRenderer.DrawText(g, RightLabel, Ui.F(8f), new Rectangle(Width / 2, Height - 17, Width - Width / 2, 16), Ui.Faint, flags | TextFormatFlags.Right);
        }
    }
}
