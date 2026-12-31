"""Build a local, dependency-free VSIX for the installed VS Code CLI."""
import base64
import json
import re
import subprocess
from tempfile import TemporaryDirectory
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / "package.json").read_text())
nls = json.loads((root / "package.nls.json").read_text())
localized = lambda value: nls.get(value[1:-1], value) if value.startswith("%") and value.endswith("%") else value
included = ("package.json", "package.nls.json", "package.nls.it.json", "src/extension.js", "src/runtime.js", "src/history.js", "src/tuning.js", "src/context-usage.js", "src/diffs.js", "src/git-snapshot.js", "src/activity.js", "src/prompt-history.js", "src/message-queue.js", "src/references.js", "src/panel.js", "src/slash-commands.js", "src/dictation.js",
            "voice/dictate", "monitor/monitor", "src/setup.js", "src/monitor.js", "src/outbox.js", "media/highlight.js", "docs/walkthrough/engine.md", "docs/walkthrough/configure.md", "docs/walkthrough/companion.md", "docs/walkthrough/engine.nls.it.md", "docs/walkthrough/configure.nls.it.md", "docs/walkthrough/companion.nls.it.md", "src/installation.js", "src/load-stages.js", "src/localization.js", "src/attachments.js", "src/render-cache.js", "src/revert-file.js", "src/instructions.js", "src/git-commit.js", "src/turn-stack.js", "src/approvals.js", "media/icon.png", "LICENSE", "licenses/ds4-MIT.txt", "docs/manual.md", "docs/quickstart.md", "docs/protocol.md", "CHANGELOG.md", "SECURITY.md", "CONTRIBUTING.md", "media/panel.js", "media/panel.css", "media/sidebar.svg", "media/editor-light.svg", "media/editor-dark.svg")
# Every local module a packaged script requires must be packaged too.
missing = sorted({
    str((root / name).parent.joinpath(target).resolve().relative_to(root)) + ("" if target.endswith(".js") else ".js")
    for name in included if name.endswith(".js") and not name.startswith("media/")
    for target in re.findall(r"require\(['\"](\.{1,2}/[^'\"]+)['\"]\)", (root / name).read_text())
} - set(included))
if missing:
    raise SystemExit("Packaged scripts require files missing from the VSIX: " + ", ".join(missing))
ns = "http://schemas.microsoft.com/developer/vsx-schema/2011"
doc = ET.Element("PackageManifest", xmlns=ns, Version="2.0.0")
meta = ET.SubElement(doc, "Metadata")
ET.SubElement(meta, "Identity", Id=manifest["name"], Version=manifest["version"],
              Publisher=manifest["publisher"], Language="en-US", TargetPlatform="darwin-arm64")
ET.SubElement(meta, "DisplayName").text = manifest["displayName"]
ET.SubElement(meta, "Description").text = localized(manifest["description"])
ET.SubElement(meta, "Categories").text = ",".join(manifest["categories"])
ET.SubElement(meta, "Tags").text = ",".join(manifest["keywords"] + ["__ext_darwin-arm64"])
props = ET.SubElement(meta, "Properties")
ET.SubElement(props, "Property", Id="Microsoft.VisualStudio.Code.Engine", Value=manifest["engines"]["vscode"])
ET.SubElement(props, "Property", Id="Microsoft.VisualStudio.Code.ExtensionKind", Value="ui")
repository = re.sub(r"\.git$", "", manifest["repository"]["url"])
for key, value in {
    "Microsoft.VisualStudio.Services.Links.Source": repository,
    "Microsoft.VisualStudio.Services.Links.GitHub": repository,
    "Microsoft.VisualStudio.Services.Links.Getstarted": repository + "#install",
    "Microsoft.VisualStudio.Services.Links.Support": manifest["bugs"]["url"],
    "Microsoft.VisualStudio.Services.Links.Learn": manifest["homepage"],
    "Microsoft.VisualStudio.Services.Branding.Color": manifest["galleryBanner"]["color"],
    "Microsoft.VisualStudio.Services.Branding.Theme": manifest["galleryBanner"]["theme"],
    "Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown": "true",
    "Microsoft.VisualStudio.Services.Content.Pricing": manifest["pricing"],
}.items():
    ET.SubElement(props, "Property", Id=key, Value=value)
ET.SubElement(ET.SubElement(doc, "Installation"), "InstallationTarget", Id="Microsoft.VisualStudio.Code")
ET.SubElement(doc, "Dependencies")
assets = ET.SubElement(doc, "Assets")
ET.SubElement(assets, "Asset", Type="Microsoft.VisualStudio.Code.Manifest", Path="extension/package.json", Addressable="true")
ET.SubElement(assets, "Asset", Type="Microsoft.VisualStudio.Services.Content.Details", Path="extension/README.md", Addressable="true")
ET.SubElement(assets, "Asset", Type="Microsoft.VisualStudio.Services.Icons.Default", Path="extension/media/icon.png", Addressable="true")
ET.SubElement(assets, "Asset", Type="Microsoft.VisualStudio.Services.Content.License", Path="extension/LICENSE", Addressable="true")
ET.SubElement(assets, "Asset", Type="Microsoft.VisualStudio.Services.Content.Changelog", Path="extension/CHANGELOG.md", Addressable="true")
types = ET.Element("Types", xmlns="http://schemas.openxmlformats.org/package/2006/content-types")
for ext, mime in {"vsixmanifest":"text/xml", "json":"application/json", "js":"text/javascript", "css":"text/css",
                  "png":"image/png","txt":"text/plain","svg":"image/svg+xml","md":"text/markdown"}.items():
    ET.SubElement(types, "Default", Extension=ext, ContentType=mime)
dist = root / "dist"
dist.mkdir(exist_ok=True)
target = dist / (manifest["name"] + "-" + manifest["version"] + ".vsix")
temporary = target.with_suffix(".tmp")
with TemporaryDirectory() as build, ZipFile(temporary, "w", compression=ZIP_DEFLATED) as z:
    voice = Path(build) / "dictate"
    subprocess.run(["xcrun", "swiftc", "-O", "-target", "arm64-apple-macos13.0", "voice/main.swift", "-o", str(voice),
                    "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist",
                    "-Xlinker", "voice/Info.plist"], cwd=root, check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", str(voice)], check=True)
    monitor = Path(build) / "monitor"
    subprocess.run(["xcrun", "swiftc", "-O", "-target", "arm64-apple-macos13.0", "monitor/main.swift", "-o", str(monitor)], cwd=root, check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", str(monitor)], check=True)
    z.writestr("[Content_Types].xml", ET.tostring(types, encoding="utf-8", xml_declaration=True))
    z.writestr("extension.vsixmanifest", ET.tostring(doc, encoding="utf-8", xml_declaration=True))
    readme = (root / "README.md").read_text(encoding="utf-8")
    # The extension details page loads remote images without credentials, so
    # it cannot fetch files from a private repository. Embed the hero, at half
    # its pixel size, and leave out the badges that need a public repository.
    with TemporaryDirectory() as folder:
        hero = Path(folder) / "hero.png"
        subprocess.run(["sips", "-Z", "1280", str(root / "media" / "hero.png"), "--out", str(hero)], check=True, capture_output=True)
        embedded = "data:image/png;base64," + base64.b64encode(hero.read_bytes()).decode()
    readme = readme.replace('src="media/hero.png"', 'src="' + embedded + '"', 1)
    readme = re.sub(r'<a href="[^"]*/(?:actions/workflows/[^"]*|releases/latest)"><img [^>]*></a>\n', "", readme)
    # Like vsce, point relative links at the repository: the extension details
    # page and its changelog tab cannot resolve them inside the VSIX.
    blob, raw = repository + "/blob/HEAD/", repository + "/raw/HEAD/"
    relative = r"(?![a-z][a-z0-9+.-]*:|#|/)"
    def absolute(text):
        text = re.sub(r"!\[([^\]]*)\]\(" + relative + r"([^)\s]+)\)", lambda m: "![" + m.group(1) + "](" + raw + m.group(2) + ")", text)
        text = re.sub(r"(?<!!)\]\(" + relative + r"([^)\s]+)\)", lambda m: "](" + blob + m.group(1) + ")", text)
        text = re.sub(r'(src)="' + relative + r'([^"]+)"', lambda m: m.group(1) + '="' + raw + m.group(2) + '"', text)
        return re.sub(r'(href)="' + relative + r'([^"]+)"', lambda m: m.group(1) + '="' + blob + m.group(2) + '"', text)
    z.writestr("extension/README.md", absolute(readme))
    z.writestr("extension/CHANGELOG.md", absolute((root / "CHANGELOG.md").read_text(encoding="utf-8")))
    for name in included:
        if name == "CHANGELOG.md": continue
        z.write({"voice/dictate": voice, "monitor/monitor": monitor}.get(name, root / name), "extension/" + name)
temporary.replace(target)
print(target)
