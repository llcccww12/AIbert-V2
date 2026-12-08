Pod::Spec.new do |s|
  s.name           = 'AIbertHtmlPreview'
  s.version        = '1.0.0'
  s.summary        = 'Loopback static HTML snapshot preview for AIbert'
  s.description    = 'A bounded read-only HTTP listener for downloaded HTML snapshots.'
  s.author         = 'AIbert'
  s.license        = { :type => 'Apache-2.0', :file => '../../../../../LICENSE' }
  s.homepage       = 'https://github.com/llcccww12/AIbert-V2'
  s.platforms      = {
    :ios => '16.4'
  }
  s.source         = { git: 'https://github.com/llcccww12/AIbert-V2.git' }
  s.swift_version  = '5.9'
  s.frameworks    = 'Network'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
